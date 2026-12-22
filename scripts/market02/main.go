//go:build marketqa

package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
	"srez/migrations"
)

const dsn = "host=/var/run/postgresql port=5432 dbname=srez_payments_sandbox user=srez sslmode=disable search_path=market02,public connect_timeout=3"

func main() {
	if len(os.Args) != 2 {
		panic("expected up, check or clean")
	}
	seedText := make([]byte, 64)
	if _, err := io.ReadFull(os.Stdin, seedText); err != nil {
		panic("missing local seed")
	}
	seed, err := hex.DecodeString(string(seedText))
	if err != nil {
		panic("invalid local seed")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err = run(ctx, os.Args[1], seed); err != nil {
		fmt.Fprintln(os.Stderr, "market02:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, action string, seed []byte) error {
	if action == "provider" {
		return providerOrder(ctx, seed)
	}
	db, err := sqlx.ConnectContext(ctx, "postgres", dsn)
	if err != nil {
		return err
	}
	defer db.Close()
	lock, err := db.Connx(ctx)
	if err != nil {
		return err
	}
	defer lock.Close()
	var ok bool
	err = lock.GetContext(ctx, &ok, `SELECT current_database()='srez_payments_sandbox'
 AND current_user='srez' AND inet_server_addr() IS NULL
 AND current_setting('cluster_name')='srez_platform_market_qa'
 AND to_regclass('market02_guard.dataset') IS NOT NULL
 AND EXISTS(SELECT FROM pg_event_trigger WHERE evtname='market02_scope_drop' AND evtenabled='O')
 AND to_regclass('public.users') IS NULL
 AND pg_try_advisory_lock(20930211)`)
	if err != nil || !ok {
		return fmt.Errorf("local QA guard refused connection: %v", err)
	}
	var installed, ready bool
	err = lock.QueryRowContext(ctx, `SELECT to_regnamespace('market02') IS NOT NULL,
 EXISTS(SELECT FROM market02_guard.dataset WHERE name='market02-v1')`).Scan(&installed, &ready)
	if err != nil {
		return err
	}
	if installed != ready {
		return fmt.Errorf("unrecognised or incomplete schema, refusing changes")
	}
	switch action {
	case "clean":
		if !ready {
			fmt.Println("market02 already empty")
			return nil
		}
		return discard(ctx, db, true)
	case "check":
		if !ready {
			return fmt.Errorf("run up first")
		}
	case "up":
		if !ready {
			if _, err = db.ExecContext(ctx, "CREATE SCHEMA market02"); err != nil {
				return err
			}
			if err = install(ctx, db, seed); err != nil {
				// Only the brand-new, unpublished schema of this invocation is eligible.
				cleanupCtx, stop := context.WithTimeout(context.Background(), 20*time.Second)
				defer stop()
				if e := discard(cleanupCtx, db, false); e != nil {
					return fmt.Errorf("%w (rollback: %v)", err, e)
				}
				return err
			}
			return nil
		}
		fmt.Println("market02-v1 already installed, verifying without reseeding")
		if err = verify(ctx, db, seed, false); err != nil {
			return err
		}
		var upgraded bool
		if err = db.GetContext(ctx, &upgraded, `SELECT manifest ? 'platform_roles' FROM market02_guard.dataset WHERE name='market02-v1'`); err != nil {
			return err
		}
		if err = migrations.Apply(ctx, db); err != nil {
			return err
		}
		if upgraded {
			if err = checkStaff(ctx, db); err != nil {
				return err
			}
			if err = upgradeSimulations(ctx, db, true); err != nil {
				return err
			}
		} else {
			if err = upgradeSimulations(ctx, db, false); err != nil {
				return err
			}
			if err = recordStaff(ctx, db, true); err != nil {
				return err
			}
		}
		return verify(ctx, db, seed, true)
	default:
		return fmt.Errorf("unknown command")
	}
	return verify(ctx, db, seed, true)
}

func install(ctx context.Context, db *sqlx.DB, seed []byte) error {
	if err := migrations.Apply(ctx, db); err != nil {
		return err
	}
	if err := populate(ctx, db, seed); err != nil {
		return err
	}
	if err := verify(ctx, db, seed, false); err != nil {
		return err
	}
	return recordStaff(ctx, db, false)
}

// Only the guarded QA installer may provision these two known fixture identities.
// The manifest marks one-time installation, so up cannot undo a revocation.
func recordStaff(ctx context.Context, db *sqlx.DB, upgrade bool) error {
	tx, err := db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `LOCK TABLE platform_roles,platform_role_audit IN ACCESS EXCLUSIVE MODE NOWAIT`); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO platform_roles(user_id,role)
 SELECT id,CASE id WHEN 4 THEN 'platform_admin' ELSE 'finance_operator' END FROM users
 WHERE (id,username) IN ((4,'qa02_admin'),(5,'qa02_finance')) AND email=username||'@example.test'
 AND NOT EXISTS(SELECT FROM platform_roles) AND NOT EXISTS(SELECT FROM platform_role_audit)`)
	if err != nil {
		return err
	}
	if n, e := result.RowsAffected(); e != nil || n != 2 {
		return fmt.Errorf("unexpected QA staff or grants")
	}
	snapshot, err := manifest(ctx, tx)
	if err != nil {
		return err
	}
	if upgrade {
		// Preserve every prior row identity except the migration journal, checked by Apply.
		result, err = tx.ExecContext(ctx, `UPDATE market02_guard.dataset SET manifest=$1::jsonb
 WHERE name='market02-v1' AND manifest-'schema_migrations'=
 $1::jsonb-ARRAY['schema_migrations','platform_roles','platform_role_audit']`, snapshot)
		if err != nil {
			return err
		}
		if n, e := result.RowsAffected(); e != nil || n != 1 {
			return fmt.Errorf("unexpected market02 rows, upgrade refused")
		}
	} else if _, err = tx.ExecContext(ctx, `INSERT INTO market02_guard.dataset VALUES('market02-v1',$1::jsonb)`, snapshot); err != nil {
		return err
	}
	if err = checkStaff(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

// Migrate only the pre-057 sealed simulations. Verify all identities before
// changing historical fixture timestamps. Production migrations never rewrite them.
func upgradeSimulations(ctx context.Context, db *sqlx.DB, staff bool) error {
	tx, err := db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	snapshot, err := manifest(ctx, tx)
	if err != nil {
		return err
	}
	var same, allowed bool
	err = tx.QueryRowContext(ctx, `SELECT manifest=$1::jsonb,
 manifest-'schema_migrations'=CASE WHEN $2 THEN $1::jsonb-'schema_migrations'
 ELSE $1::jsonb-ARRAY['schema_migrations','platform_roles','platform_role_audit'] END
 FROM market02_guard.dataset WHERE name='market02-v1' FOR UPDATE`, snapshot, staff).Scan(&same, &allowed)
	if err != nil || same {
		return err
	}
	if !allowed {
		return fmt.Errorf("unrecognised fixture rows, migration refused")
	}
	res, err := tx.ExecContext(ctx, `UPDATE payment_attempts p SET origin='simulation' FROM qa02_cases c
 WHERE p.order_id=c.order_id AND c.source='simulation' AND p.origin='unknown' AND p.test`)
	if err != nil {
		return err
	}
	if n, e := res.RowsAffected(); e != nil || n != 28 {
		return fmt.Errorf("unexpected legacy attempts")
	}
	_, err = tx.ExecContext(ctx, `WITH corrected AS (
 UPDATE payment_attempts p SET provider_captured_at=op.created_at
 FROM payment_operations op WHERE p.origin='simulation' AND p.status='succeeded'
 AND op.payment_id=p.id AND op.operation='succeeded' AND p.provider_captured_at=p.created_at
 RETURNING order_id,provider_captured_at)
 UPDATE orders o SET paid_at=c.provider_captured_at FROM corrected c WHERE c.order_id=o.id`)
	if err != nil {
		return err
	}
	if staff {
		if _, err = tx.ExecContext(ctx, "UPDATE market02_guard.dataset SET manifest=$1::jsonb WHERE name='market02-v1'", snapshot); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// Store row identities, including composite keys. A new table or unrelated
// row prevents cleanup. Session rows must belong to these same fixture users.
func manifest(ctx context.Context, tx *sqlx.Tx) (string, error) {
	var tables []struct {
		Name string
		Keys string
	}
	err := tx.SelectContext(ctx, &tables, `SELECT t.relname AS name,
 coalesce(string_agg(quote_ident(a.attname),',' ORDER BY a.attnum),'') AS keys
 FROM pg_class t LEFT JOIN pg_index i ON i.indrelid=t.oid AND i.indisprimary
 LEFT JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=ANY(i.indkey)
 WHERE t.relnamespace='market02'::regnamespace AND t.relkind IN ('r','p','m')
 GROUP BY t.relname ORDER BY t.relname`)
	if err != nil {
		return "", err
	}
	rows := map[string]string{}
	for _, t := range tables {
		table := "market02." + pq.QuoteIdentifier(t.Name)
		if _, err = tx.ExecContext(ctx, "LOCK TABLE "+table+" IN ACCESS EXCLUSIVE MODE NOWAIT"); err != nil {
			return "", err
		}
		if t.Name == "auth_sessions" || t.Name == "auth_refresh_tokens" {
			continue
		}
		keys := t.Keys
		if keys == "" {
			keys = "*"
		}
		var digest string
		err = tx.GetContext(ctx, &digest, `SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,',' ORDER BY to_jsonb(r)::text),''),'UTF8')),'hex') FROM (SELECT `+keys+" FROM "+table+") r")
		if err != nil {
			return "", err
		}
		rows[t.Name] = digest
	}
	b, err := json.Marshal(rows)
	return string(b), err
}

func discard(ctx context.Context, db *sqlx.DB, sealed bool) error {
	tx, err := db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if sealed {
		snapshot, err := manifest(ctx, tx)
		if err != nil {
			return err
		}
		var same bool
		err = tx.GetContext(ctx, &same, `SELECT manifest=$1::jsonb AND NOT EXISTS
    (SELECT FROM market02.users WHERE username NOT LIKE 'qa02\_%' OR username IS NULL OR email<>username||'@example.test')
    FROM market02_guard.dataset WHERE name='market02-v1' FOR UPDATE`, snapshot)
		if err != nil {
			return err
		}
		if !same {
			return fmt.Errorf("fixture identities changed, cleanup refused")
		}
	} else {
		var exists bool
		if err = tx.GetContext(ctx, &exists, "SELECT EXISTS(SELECT FROM market02_guard.dataset)"); err != nil || exists {
			return fmt.Errorf("already published")
		}
	}
	if _, err = tx.ExecContext(ctx, `SET LOCAL market02.clean='on';
 DROP SCHEMA market02 CASCADE;
 DELETE FROM market02_guard.dataset WHERE name='market02-v1'`); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	fmt.Println("market02 fixture schema removed")
	return nil
}
