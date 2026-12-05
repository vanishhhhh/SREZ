package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/jmoiron/sqlx"
)

type AddressBudget struct{ db *sqlx.DB }

func NewAddressBudget(db *sqlx.DB) *AddressBudget { return &AddressBudget{db: db} }

func (b *AddressBudget) Reserve(ctx context.Context, user, ip string) (bool, error) {
	tx, err := b.db.BeginTxx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var now time.Time
	if err = tx.GetContext(ctx, &now, "SELECT clock_timestamp()"); err != nil {
		return false, err
	}
	minute := now.UTC().Truncate(time.Minute)
	day := now.UTC().Add(3 * time.Hour).Truncate(24 * time.Hour).Add(-3 * time.Hour)
	for _, limit := range []struct {
		key    string
		window time.Time
		max    int
	}{
		{"global:second", now.UTC().Truncate(time.Second), 15}, {"global:minute", minute, 180}, {"global:day", day, 9000}, {"user:" + user, minute, 30}, {"ip:" + ip, minute, 60},
	} {
		var used int
		err = tx.GetContext(ctx, &used, `INSERT INTO address_suggestion_budgets(budget_key,window_start,used)
 VALUES($1,$2,1) ON CONFLICT (budget_key,window_start) DO UPDATE SET used=address_suggestion_budgets.used+1
 WHERE address_suggestion_budgets.used<$3 RETURNING used`, limit.key, limit.window, limit.max)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if limit.key == "global:day" && used == 1 {
			if _, err = tx.ExecContext(ctx, "DELETE FROM address_suggestion_budgets WHERE window_start<$1", day.AddDate(0, 0, -1)); err != nil {
				return false, err
			}
		}
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}
