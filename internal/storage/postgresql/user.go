package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/jmoiron/sqlx"

	"srez/internal/entities"
	"srez/internal/usecase"
)

type Users struct {
	db *sqlx.DB
}

func NewUsers(db *sqlx.DB) *Users {
	return &Users{db: db}
}

type userRow struct {
	ID                        int64         `db:"id"`
	Email                     string        `db:"email"`
	Username                  string        `db:"username"`
	DisplayName               string        `db:"display_name"`
	PasswordHash              string        `db:"password_hash"`
	AvatarURL                 string        `db:"avatar_url"`
	AvatarMediaID             sql.NullInt64 `db:"avatar_media_id"`
	CreatedAt                 time.Time     `db:"created_at"`
	UpdatedAt                 time.Time     `db:"updated_at"`
	EmailVerifiedAt           *time.Time    `db:"email_verified_at"`
	EmailVerificationRequired bool          `db:"email_verification_required"`
}

func (r userRow) user() (*entities.User, error) {
	return entities.RestoreUser(entities.UserState{
		ID: r.ID, Email: r.Email, Username: r.Username, DisplayName: r.DisplayName,
		PasswordHash: r.PasswordHash, AvatarURL: r.AvatarURL, AvatarMediaID: r.AvatarMediaID.Int64, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
		EmailVerifiedAt: r.EmailVerifiedAt, EmailVerificationRequired: r.EmailVerificationRequired,
	})
}

// Project the requested name for entity validation only. Lookups and uniqueness use username.
const userColumns = "id, email, COALESCE(username,pending_username) AS username, " + userDetails
const assignedUserColumns = "id, email, username, " + userDetails
const userDetails = "display_name, password_hash, avatar_url, avatar_media_id, created_at, updated_at, email_verified_at, email_verification_required"

func (s *Users) List(ctx context.Context) ([]entities.User, error) {
	var rows []userRow
	if err := s.db.SelectContext(ctx, &rows, `SELECT `+userColumns+` FROM users ORDER BY id`); err != nil {
		return nil, err
	}
	users := make([]entities.User, 0, len(rows))
	for _, row := range rows {
		user, err := row.user()
		if err != nil {
			return nil, err
		}
		users = append(users, *user)
	}
	return users, nil
}

func (s *Users) Get(ctx context.Context, id int64) (*entities.User, error) {
	var row userRow
	err := s.db.GetContext(ctx, &row, `SELECT `+userColumns+` FROM users WHERE id = $1`, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return row.user()
}

func (s *Users) Insert(ctx context.Context, user entities.User) (*entities.User, error) {
	const query = `INSERT INTO users (email, username, display_name, password_hash, avatar_url, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (username) DO NOTHING
		RETURNING ` + assignedUserColumns
	var row userRow
	err := s.db.GetContext(ctx, &row, query, user.Email(), user.Username(), user.DisplayName(),
		user.PasswordHash(), user.AvatarURL(), user.CreatedAt(), user.UpdatedAt())
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return row.user()
}

func (s *Users) Update(ctx context.Context, id int64, displayName, avatarURL *string, now time.Time) (*entities.User, error) {
	const query = `UPDATE users
		SET display_name = COALESCE($2, display_name),
		    avatar_url = COALESCE($3, avatar_url),
		    updated_at = GREATEST(updated_at, $4)
		WHERE id = $1
		RETURNING ` + userColumns
	var row userRow
	err := s.db.GetContext(ctx, &row, query, id, displayName, avatarURL, now)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return row.user()
}

func (s *Users) Delete(ctx context.Context, id int64) (bool, error) {
	result, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = $1`, id)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count > 0, err
}

// Count a parent purchase once, only after every brand has delivered its part.
func (s *Users) Statistics(ctx context.Context, uid int64) (usecase.ProfileStatistics, error) {
	var stats usecase.ProfileStatistics
	err := s.db.GetContext(ctx, &stats, `SELECT u.created_at,
 greatest(0,floor(extract(epoch FROM (now()-u.created_at))/86400))::bigint AS days,
 (SELECT count(*) FROM favorites WHERE user_id=u.id) AS favorites,
 (SELECT count(*) FROM brand_follows f JOIN brands b ON b.id=f.brand_id WHERE f.user_id=u.id AND b.status='active') AS subscriptions,
 (SELECT count(*) FROM orders o `+orderFinanceJoin+`
 WHERE o.user_id=u.id AND o.status='paid' AND financial.state='paid'
 AND (SELECT bool_and(COALESCE(f.state='delivered' AND NOT f.returned,false))
 FROM brand_orders bo LEFT JOIN brand_fulfillments f ON f.brand_order_id=bo.id WHERE bo.order_id=o.id)) AS purchases
 FROM users u WHERE u.id=$1`, uid)
	if errors.Is(err, sql.ErrNoRows) {
		return stats, usecase.ErrUserNotFound
	}
	return stats, err
}
