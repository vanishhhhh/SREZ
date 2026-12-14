package main

import (
	"context"
	"fmt"

	"github.com/jmoiron/sqlx"
)

// A database marked as demo stays demo; disabling payments never removes the mark.
func configureDemoDatabase(ctx context.Context, db *sqlx.DB, enabled bool) error {
	var existing bool
	if err := db.GetContext(ctx, &existing, `SELECT demo FROM deployment_mode WHERE singleton`); err != nil {
		return err
	}
	if existing && enabled {
		return nil
	}
	if existing && !enabled {
		return fmt.Errorf("demo database requires SREZ_DEMO_MODE=true")
	}
	if !enabled {
		return nil
	}
	tx, err := db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `LOCK TABLE orders IN ACCESS EXCLUSIVE MODE`); err != nil {
		return err
	}
	var marked bool
	if err = tx.GetContext(ctx, &marked, `SELECT demo FROM deployment_mode WHERE singleton FOR UPDATE`); err != nil {
		return err
	}
	if marked && !enabled {
		return fmt.Errorf("demo database requires SREZ_DEMO_MODE=true")
	}
	if enabled && !marked {
		if _, err = tx.ExecContext(ctx, `UPDATE orders SET is_demo=true, payment_sandbox=true`); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `UPDATE deployment_mode SET demo=true WHERE singleton`); err != nil {
			return err
		}
	}
	return tx.Commit()
}
