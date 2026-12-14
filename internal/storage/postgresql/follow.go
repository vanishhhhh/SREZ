package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"srez/internal/usecase"
)

func (b *Brands) SetFollow(ctx context.Context, user, brand int64, on bool, digest []byte) error {
	if !on {
		_, err := b.db.ExecContext(ctx, "DELETE FROM brand_follows WHERE user_id=$1 AND brand_id=$2", user, brand)
		return err
	}
	tx, err := b.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id int64
	err = tx.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 AND status='active' FOR SHARE", brand)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrBrandNotFound
	}
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, "INSERT INTO brand_follows(user_id,brand_id) VALUES($1,$2) ON CONFLICT DO NOTHING", user, brand)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 1 {
		_, err = tx.ExecContext(ctx, `WITH first_follow AS (
 INSERT INTO brand_first_follows(user_id,brand_id,qr_id)
 VALUES($1,$2,(SELECT qr_id FROM brand_qr_visits WHERE digest=$3 AND brand_id=$2 AND expires_at>now() FOR UPDATE))
 ON CONFLICT DO NOTHING RETURNING qr_id
 ) DELETE FROM brand_qr_visits WHERE digest=$3 AND qr_id IN (SELECT qr_id FROM first_follow)`, user, brand, digest)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (b *Brands) Directory(ctx context.Context, user, brand, offset int64, only bool) ([]usecase.FollowBrand, int64, int64, error) {
	tx, err := b.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, 0, 0, err
	}
	defer tx.Rollback()
	var totals struct {
		AllCount int64
		Mine     int64
	}
	if brand == 0 {
		err = tx.GetContext(ctx, &totals, `SELECT count(*) allcount,count(f.user_id) mine FROM brands b LEFT JOIN brand_follows f ON f.brand_id=b.id AND f.user_id=$1 WHERE b.status='active'`, user)
		if err != nil {
			return nil, 0, 0, err
		}
	}
	var rows []struct {
		brandRow
		Following bool
		Followers int64
	}
	err = tx.SelectContext(ctx, &rows, `SELECT b.*,f.user_id IS NOT NULL AS following,
 (SELECT count(*) FROM brand_follows WHERE brand_id=b.id) AS followers
 FROM (SELECT `+brandColumns+` FROM brands WHERE status='active' AND ($2::bigint=0 OR id=$2)) b
 LEFT JOIN brand_follows f ON f.brand_id=b.id AND f.user_id=$1
 WHERE NOT $3::boolean OR f.user_id IS NOT NULL
 ORDER BY CASE WHEN $3 THEN f.created_at END DESC,b.id LIMIT 24 OFFSET $4`, user, brand, only, offset)
	if err != nil {
		return nil, 0, 0, err
	}
	items := make([]usecase.FollowBrand, 0, len(rows))
	for _, r := range rows {
		br, e := r.brand()
		if e != nil {
			return nil, 0, 0, e
		}
		items = append(items, usecase.FollowBrand{Brand: *br, Following: r.Following, Followers: r.Followers})
	}
	if only {
		totals.AllCount = totals.Mine
	}
	return items, totals.AllCount, totals.Mine, tx.Commit()
}
