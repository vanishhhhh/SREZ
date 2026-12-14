package postgresql_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"srez/internal/devseed"
	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresPromocodeCommerceTerminalRecovery(t *testing.T) {
	for _, active := range []bool{false, true} {
		for _, expiry := range []bool{false, true} {
			t.Run(fmt.Sprintf("active_%t_expiry_%t", active, expiry), func(t *testing.T) {
				var f pvmFixture
				if active {
					f = inventorySandboxFixture(t)
					enableSyntheticInventory(t, f, f.variant)
				} else {
					f = newPVMFixture(t, true)
				}
				orders, cart := commerceFixture(t, f)
				ctx := t.Context()
				first := commerceCampaign(t, f, "RECOVERY-FIRST", 500, nil, true)
				pvmCheck(t, devseed.Apply(ctx, f.db))
				other := f
				pvmCheck(t, f.db.QueryRowx(`SELECT p.brand_id,v.id FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id
     JOIN products p ON p.id=c.product_id JOIN brands b ON b.id=p.brand_id
     WHERE p.brand_id<>$1 AND p.status='published' AND b.status='active' AND v.stock>0 ORDER BY v.id LIMIT 1`, f.brand).Scan(&other.brand, &other.variant))
				exec(t, f.db, `INSERT INTO brand_memberships(user_id,brand_id,role,status,joined_at,created_at,updated_at)
      VALUES($1,$2,'owner','active',now(),now(),now())`, f.owner, other.brand)
				second := commerceCampaign(t, other, "RECOVERY-SECOND", 500, nil, true)
				pickCommerce(t, orders, cart, f.owner, f.variant, first.Campaign.Code)
				q := pickCommerce(t, orders, cart, f.owner, other.variant, second.Campaign.Code)
				order, err := orders.CheckoutWithQuote(ctx, f.owner, nil, q.Token, "terminal-recovery-order")
				pvmCheck(t, err)
				pay := postgresql.NewPayments(f.db)
				a, err := pay.Begin(ctx, f.owner, order.ID(), strings.Repeat("a", 32), "return")
				pvmCheck(t, err)

				// Preserve the usual invariant for intact orders, including explicit
				// attempts to misuse the exceptional terminal path.
				if _, err = f.db.Exec(`INSERT INTO order_promocode_recoveries(order_id,terminal_status) VALUES($1,'cancelled')`, order.ID()); err == nil {
					t.Fatal("intact ledger accepted recovery")
				}
				if _, err = f.db.Exec(`UPDATE orders SET status='cancelled',cancelled_at=$2 WHERE id=$1`, order.ID(), a.Created); err == nil {
					t.Fatal("ordinary close accepted held ledger")
				}

				// Corruption is introduced only in the disposable fixture.
				exec(t, f.db, "ALTER TABLE order_promocode_redemptions DISABLE TRIGGER promo_redemption_transition")
				exec(t, f.db, "DELETE FROM order_promocode_redemptions WHERE order_id=$1 AND brand_id=$2", order.ID(), f.brand)
				exec(t, f.db, "ALTER TABLE order_promocode_redemptions ENABLE TRIGGER promo_redemption_transition")
				if _, err = f.db.Exec(`INSERT INTO order_promocode_recoveries(order_id,terminal_status) VALUES($1,'cancelled')`, order.ID()); err == nil {
					t.Fatal("standalone recovery evidence committed")
				}

				// Closing the lifecycle and promo ledger alone must leave no
				// committed exception while inventory still holds the items.
				tx, err := f.db.BeginTxx(ctx, nil)
				pvmCheck(t, err)
				defer tx.Rollback()
				_, err = tx.ExecContext(ctx, `INSERT INTO order_promocode_recoveries(order_id,terminal_status) VALUES($1,'cancelled')`, order.ID())
				pvmCheck(t, err)
				_, err = tx.ExecContext(ctx, `UPDATE order_promocode_redemptions SET state='released',
				  settled_at=GREATEST(held_at,$2),settlement_reason='order_cancelled' WHERE order_id=$1`, order.ID(), a.Created)
				pvmCheck(t, err)
				_, err = tx.ExecContext(ctx, `UPDATE orders SET status='cancelled',cancelled_at=$2 WHERE id=$1`, order.ID(), a.Created)
				pvmCheck(t, err)
				if err = tx.Commit(); err == nil {
					t.Fatal("terminal recovery committed without releasing stock")
				}

				// Fail after the evidence and release operations to verify atomic rollback.
				exec(t, f.db, `ALTER TABLE orders ADD CONSTRAINT fixture_reject_terminal CHECK (status NOT IN ('cancelled','expired'))`)
				target := "cancelled"
				closeOrder := func() error { _, err := orders.Cancel(ctx, f.owner, order.ID()); return err }
				if expiry {
					target = "expired"
					closeOrder = func() error { _, err := orders.Expire(ctx, order.CancelBefore().Add(time.Second), 20); return err }
				}
				if err := closeOrder(); err == nil {
					t.Fatal("rollback fixture failed to block recovery")
				}
				if count(t, f.db, "order_promocode_recoveries") != 0 {
					t.Fatal("recovery evidence survived rollback")
				}
				redemptionState(t, f, order.ID(), "held")
				var heldStock int
				pvmCheck(t, f.db.Get(&heldStock, "SELECT stock FROM product_variants WHERE id=$1", f.variant))
				if heldStock != 0 {
					t.Fatal("stock release survived rollback", heldStock)
				}
				exec(t, f.db, "ALTER TABLE orders DROP CONSTRAINT fixture_reject_terminal")

				if active != expiry {
					// Start capture and terminal closure together. Both serialize through
					// the existing order/catalog locks, regardless of which wins.
					firstDone, secondDone := make(chan error, 1), make(chan error, 1)
					start := make(chan struct{})
					go func() { <-start; firstDone <- closeOrder() }()
					go func() {
						<-start
						secondDone <- pay.Apply(ctx, a, payments.ProviderPayment{ID: "recovery-capture", Status: "succeeded", Amount: a.Amount, CapturedAt: a.Created})
					}()
					close(start)
					pvmCheck(t, <-firstDone)
					pvmCheck(t, <-secondDone)
				} else {
					pvmCheck(t, pay.Apply(ctx, a, payments.ProviderPayment{ID: "recovery-capture", Status: "succeeded", Amount: a.Amount, CapturedAt: a.Created}))
					// No accepted capture means no fulfillment, including the QA path.
					var bo int64
					pvmCheck(t, f.db.Get(&bo, "SELECT id FROM brand_orders WHERE order_id=$1 AND brand_id=$2", order.ID(), f.brand))
					cmd := fulfillmentCommand(f, bo, 0, 1, entities.FulfillmentApprove)
					if _, err = f.m.FulfillBrandOrder(ctx, f.owner, cmd); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
						t.Fatal("normal fulfillment", err)
					}
					if _, err = f.m.FulfillBrandOrder(postgresql.SyntheticFulfillmentTestContext(ctx), f.owner, cmd); err == nil {
						t.Fatal("damaged order became eligible for synthetic fulfillment")
					}
					pvmCheck(t, closeOrder())
				}
				pvmCheck(t, pay.Apply(ctx, a, payments.ProviderPayment{ID: "recovery-capture", Status: "succeeded", Amount: a.Amount, CapturedAt: a.Created}))
				pvmCheck(t, closeOrder())
				if count(t, f.db, "payment_refunds") != 1 || count(t, f.db, "order_promocode_recoveries") != 1 {
					t.Fatal("compensation or recovery evidence was duplicated")
				}
				want, err := orders.Get(ctx, f.owner, order.ID())
				pvmCheck(t, err)
				if want.Status() != target || want.TotalKopecks() != order.TotalKopecks() || want.DiscountKopecks() != order.DiscountKopecks() {
					t.Fatalf("invalid recovered order: %+v", want.State())
				}
				var evidence bool
				pvmCheck(t, f.db.Get(&evidence, `SELECT terminal_status=$2 AND reason='ledger_mismatch' AND expected_net_kopecks=$3
      AND expected_discount_kopecks=1000 AND jsonb_array_length(observed_ledger)=1
      AND observed_ledger->0->>'state'='held' AND expected_brand_discounts->>$4='500'
      FROM order_promocode_recoveries WHERE order_id=$1`, order.ID(), target, order.TotalKopecks(), fmt.Sprint(f.brand)))
				if !evidence {
					t.Fatal("wrong recovery evidence")
				}
				if _, err = f.db.Exec("DELETE FROM order_promocode_recoveries WHERE order_id=$1", order.ID()); err == nil {
					t.Fatal("audit row mutable")
				}
				redemptionState(t, f, order.ID(), "released")
				if active {
					assertOrderInventory(t, f, f.variant, 1, 0, 0, 2, "released")
				} else {
					var released int
					pvmCheck(t, f.db.Get(&released, `SELECT count(*) FROM order_reservations
       WHERE order_id=$1 AND product_variant_id=$2 AND released_at IS NOT NULL`, order.ID(), f.variant))
					if released != 1 {
						t.Fatal("legacy stock hold was not released")
					}
				}
				refreshed := pickCommerce(t, orders, cart, f.owner, other.variant, second.Campaign.Code)
				if refreshed.Block != "" {
					t.Fatal("released first-only hold still blocks purchase", refreshed.Block)
				}
			})
		}
	}
}

func TestPostgresPromocodeCommerceUpgradeFrom040(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "043_promocode_terminal_recovery.sql")
	// The fixture is written by the current application, which also needs 042.
	// Install its additive schema for fixture generation, then remove it so the
	// upgrader starts from the original 040 journal and schema.
	exec(t, db, `CREATE TABLE promocode_operation_slots(actor_id bigint, brand_scope bigint, request_key text);
 ALTER TABLE brand_orders ADD COLUMN snapshot_brand_name text`)
	f := seedPVMFixture(t, db, true)
	orders, cart := commerceFixture(t, f)
	promo := commerceCampaign(t, f, "UPGRADE-RECOVERY", 500, nil, false)
	q := pickCommerce(t, orders, cart, f.owner, f.variant, promo.Campaign.Code)
	order, err := orders.CheckoutWithQuote(t.Context(), f.owner, nil, q.Token, "upgrade-terminal-recovery")
	pvmCheck(t, err)
	exec(t, db, `DROP TABLE promocode_operation_slots; ALTER TABLE brand_orders DROP COLUMN snapshot_brand_name`)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	redemptionState(t, f, order.ID(), "held")
	_, err = orders.Cancel(t.Context(), f.owner, order.ID())
	pvmCheck(t, err)
	redemptionState(t, f, order.ID(), "released")
	if count(t, db, "order_promocode_recoveries") != 0 {
		t.Fatal("intact legacy discounted order entered recovery")
	}
}
