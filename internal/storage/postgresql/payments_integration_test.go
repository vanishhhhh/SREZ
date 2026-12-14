package postgresql_test

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresSandboxPaymentLifecycle(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	repository := postgresql.NewPayments(f.db)

	_, err := buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	if _, err = repository.Begin(ctx, f.owner+5000, order.ID(), strings.Repeat("z", 32), "return"); !errors.Is(err, payments.ErrNotFound) {
		t.Fatal("foreign order exposed", err)
	}

	// The permanent demo flag must still surface when sandbox payment is off.
	exec(t, f.db, `UPDATE orders SET payment_sandbox=false WHERE id=$1`, order.ID())
	demoOrders, _, err := f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10})
	pvmCheck(t, err)
	if len(demoOrders) != 1 || !demoOrders[0].Sandbox {
		t.Fatal("demo order must remain marked after sandbox payment is disabled")
	}
	exec(t, f.db, `UPDATE orders SET payment_sandbox=true WHERE id=$1`, order.ID())

	var wg sync.WaitGroup
	const attempts = 8
	results := make(chan payments.Attempt, attempts)
	failures := make(chan error, attempts)
	for i := range attempts {
		wg.Go(func() {
			a, err := repository.Begin(ctx, f.owner, order.ID(), fmt.Sprintf("%032x", i+1), "return")
			if err != nil {
				failures <- err
				return
			}
			results <- a
		})
	}
	wg.Wait()
	close(results)
	close(failures)
	for err := range failures {
		t.Fatal(err)
	}
	var a payments.Attempt
	for one := range results {
		if a.ID != "" && one.ID != a.ID {
			t.Fatal("duplicate payment attempt")
		}
		a = one
	}
	if a.Amount != order.TotalKopecks() {
		t.Fatal("amount differs from snapshot")
	}
	event := payments.ProviderPayment{ID: "test-pay-canceled", Amount: a.Amount, Status: "canceled"}
	pvmCheck(t, repository.Apply(ctx, a, event))
	pvmCheck(t, repository.Apply(ctx, a, event))
	next, err := repository.Begin(ctx, f.owner, order.ID(), strings.Repeat("b", 32), "return")
	pvmCheck(t, err)
	if a.ID == next.ID {
		t.Fatal("canceled payment cannot be retried")
	}
	// The provider reports a success after the local deadline, while the hold is intact.
	exec(t, f.db, `UPDATE orders SET created_at=created_at-interval '16 minutes',
		cancel_before=cancel_before-interval '16 minutes' WHERE id=$1`, order.ID())
	exec(t, f.db, `UPDATE payment_attempts SET created_at=created_at-interval '2 minutes' WHERE order_id=$1`, order.ID())
	next, err = repository.Current(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	event = payments.ProviderPayment{ID: "test-pay-success", Amount: next.Amount, Status: "succeeded"}
	pvmCheck(t, repository.Apply(ctx, next, event))
	uncertain, err := repository.Current(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if uncertain.Status != "manual_review" || uncertain.ProviderID != event.ID {
		t.Fatal("capture without timestamp must await provider evidence")
	}
	event.CapturedAt = next.Created.Add(time.Second)
	exec(t, f.db, `UPDATE payment_attempts SET next_check_at=clock_timestamp() WHERE id=$1`, next.ID)
	oldClaims, err := repository.Due(ctx)
	pvmCheck(t, err)
	if len(oldClaims) != 1 {
		t.Fatal("expected first claim")
	}
	competing, err := repository.Due(ctx)
	pvmCheck(t, err)
	if len(competing) != 0 {
		t.Fatal("worker should not acquire a live lease")
	}
	requestObservation, err := repository.Current(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	pvmCheck(t, repository.Apply(ctx, requestObservation, event))
	stillManual, err := repository.Current(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if stillManual.Status != "manual_review" || stillManual.Claim != oldClaims[0].Claim {
		t.Fatal("request altered an active claim")
	}
	exec(t, f.db, `UPDATE payment_attempts SET lease_until=clock_timestamp() WHERE id=$1`, next.ID)
	newClaims, err := repository.Due(ctx)
	pvmCheck(t, err)
	if len(newClaims) != 1 || newClaims[0].Claim <= oldClaims[0].Claim {
		t.Fatal("expired claim must be replaced")
	}
	pvmCheck(t, repository.Apply(ctx, oldClaims[0], event))
	uncertain, err = repository.Current(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if uncertain.Status != "manual_review" {
		t.Fatal("stale worker persisted a result")
	}
	pvmCheck(t, repository.Apply(ctx, newClaims[0], event))
	pvmCheck(t, repository.Apply(ctx, next, event))
	paid, err := orders.Get(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if paid.Status() != "paid" {
		t.Fatal(paid.Status())
	}
	var consumed int
	pvmCheck(t, f.db.Get(&consumed, `SELECT count(*) FROM order_reservations
 WHERE order_id=$1 AND consumed_at IS NOT NULL AND released_at IS NULL`, order.ID()))
	if consumed != 1 {
		t.Fatal("expected exactly one consumed hold")
	}
	if err = f.m.DeleteVariant(ctx, f.owner, f.product, f.color, f.variant); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("unresolved paid reservation must retain its variant", err)
	}
	if count(t, f.db, "inventory_balances") != 0 || count(t, f.db, "inventory_movements") != 0 {
		t.Fatal("sandbox lifecycle should not use the Phase 4A ledger")
	}
	if _, err = repository.Begin(ctx, f.owner, order.ID(), strings.Repeat("c", 32), "return"); !errors.Is(err, payments.ErrConflict) {
		t.Fatal(err)
	}

	refund, err := repository.BeginRefund(ctx, order.ID(), "operator-first", 1)
	pvmCheck(t, err)
	repeat, err := repository.BeginRefund(ctx, order.ID(), "operator-first", 1)
	pvmCheck(t, err)
	if repeat.ID != refund.ID || repeat.Amount != 1 {
		t.Fatal(repeat)
	}
	if _, err = repository.BeginRefund(ctx, order.ID(), "operator-first", 2); !errors.Is(err, payments.ErrConflict) {
		t.Fatal(err)
	}
	pvmCheck(t, repository.ApplyRefund(ctx, refund, payments.ProviderRefund{ID: "partial", Amount: 1, Status: "succeeded", PaymentID: event.ID}))
	projected, _, err := f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].PaymentState != "partially_refunded" || projected[0].Total != paid.TotalKopecks() {
		t.Fatal(projected)
	}
	failed, err := repository.BeginRefund(ctx, order.ID(), "operator-canceled", 0)
	pvmCheck(t, err)
	pvmCheck(t, repository.ApplyRefund(ctx, failed, payments.ProviderRefund{ID: "canceled-refund", Amount: failed.Amount, Status: "canceled", PaymentID: event.ID}))
	projected, _, err = f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10, PaymentState: "manual_review"})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].Lifecycle != "paid" || projected[0].Total != paid.TotalKopecks() {
		t.Fatal(projected)
	}
	projected, _, err = f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10, PaymentState: "partially_refunded"})
	pvmCheck(t, err)
	if len(projected) != 0 {
		t.Fatal("canceled outstanding refund appeared as normal partial refund", projected)
	}
	rest, err := repository.BeginRefund(ctx, order.ID(), "operator-rest", 0)
	pvmCheck(t, err)
	if rest.Amount != paid.TotalKopecks()-1 {
		t.Fatal(rest.Amount)
	}
	pvmCheck(t, repository.ApplyRefund(ctx, rest, payments.ProviderRefund{ID: "rest", Amount: rest.Amount, Status: "succeeded", PaymentID: event.ID}))
	view, err := repository.View(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if view.Refunded != paid.TotalKopecks() || view.RefundPending {
		t.Fatal(view)
	}
	projected, _, err = f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10, PaymentState: "refunded"})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].Lifecycle != "paid" || !projected[0].Sandbox {
		t.Fatal(projected)
	}

}

func TestPostgresSandboxLateSuccessCreatesOneRefund(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	repository := postgresql.NewPayments(f.db)
	_, err := buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	a, err := repository.Begin(ctx, f.owner, order.ID(), strings.Repeat("a", 32), "return")
	pvmCheck(t, err)
	n, err := orders.Expire(ctx, order.CancelBefore().Add(time.Second), 100)
	pvmCheck(t, err)
	if n != 1 {
		t.Fatal(n)
	}
	event := payments.ProviderPayment{ID: "late-paid", CapturedAt: a.Created, Amount: a.Amount, Status: "succeeded"}
	pvmCheck(t, repository.Apply(ctx, a, event))
	pvmCheck(t, repository.Apply(ctx, a, event))
	saved, err := orders.Get(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if saved.Status() != "expired" {
		t.Fatal(saved.Status())
	}
	refunds, err := repository.DueRefunds(ctx)
	pvmCheck(t, err)
	if len(refunds) != 1 || refunds[0].Amount != a.Amount || refunds[0].ProviderPaymentID != event.ID {
		t.Fatal(refunds)
	}
	projected, _, err := f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].Lifecycle != "expired" || projected[0].PaymentState != "refund_pending" || !projected[0].Sandbox {
		t.Fatal(projected)
	}

	old := refunds[0]
	pvmCheck(t, repository.ApplyRefund(ctx, old, payments.ProviderRefund{ID: "refund-late", PaymentID: event.ID, Amount: old.Amount, Status: "pending"}))
	exec(t, f.db, `UPDATE payment_refunds SET next_check_at=clock_timestamp() WHERE id=$1`, old.ID)
	claimed, err := repository.DueRefunds(ctx)
	pvmCheck(t, err)
	if len(claimed) != 1 {
		t.Fatal("expected pending refund claim")
	}
	requestRefund := claimed[0]
	requestRefund.Leased = false
	pvmCheck(t, repository.ApplyRefund(ctx, requestRefund, payments.ProviderRefund{ID: "refund-late", PaymentID: event.ID, Amount: old.Amount, Status: "succeeded"}))
	requestView, err := repository.View(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if requestView.Refunded != 0 || !requestView.RefundPending {
		t.Fatal("request settled a worker-owned refund", requestView)
	}
	pvmCheck(t, repository.QueueNotification(ctx, "refund-late", true))
	competing, err := repository.DueRefunds(ctx)
	pvmCheck(t, err)
	if len(competing) != 0 {
		t.Fatal("webhook invalidated the active refund lease")
	}
	exec(t, f.db, `UPDATE payment_refunds SET lease_until=clock_timestamp(),next_check_at=clock_timestamp() WHERE id=$1`, old.ID)
	reclaimed, err := repository.DueRefunds(ctx)
	pvmCheck(t, err)
	if len(reclaimed) != 1 || reclaimed[0].Claim <= claimed[0].Claim {
		t.Fatal("expected new claim after interruption")
	}
	settled := payments.ProviderRefund{ID: "refund-late", PaymentID: event.ID, Amount: old.Amount, Status: "succeeded"}
	pvmCheck(t, repository.ApplyRefund(ctx, claimed[0], settled))
	view, err := repository.View(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if view.Refunded != 0 || !view.RefundPending {
		t.Fatal("stale claim changed refund", view)
	}
	pvmCheck(t, repository.ApplyRefund(ctx, reclaimed[0], settled))
	view, err = repository.View(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if view.Refunded != old.Amount || view.RefundPending {
		t.Fatal("current claim did not settle refund", view)
	}

}

func TestPostgresPaymentRacesReservationRelease(t *testing.T) {
	testPaymentRacesReservationRelease(t, false, false)
}

func TestPostgresOrderInventoryPaymentRaces(t *testing.T) {
	testPaymentRacesReservationRelease(t, true, false)
}

func TestPostgresPromocodeCommercePaymentRaces(t *testing.T) {
	t.Run("legacy_inventory", func(t *testing.T) { testPaymentRacesReservationRelease(t, false, true) })
	t.Run("active_inventory", func(t *testing.T) { testPaymentRacesReservationRelease(t, true, true) })
}

func testPaymentRacesReservationRelease(t *testing.T, active, withPromo bool) {
	for _, expiry := range []bool{false, true} {
		for _, paymentFirst := range []bool{false, true} {
			t.Run(fmt.Sprintf("expiry_%t_payment_first_%t", expiry, paymentFirst), func(t *testing.T) {
				var f pvmFixture
				if active {
					f = inventorySandboxFixture(t)
					enableSyntheticInventory(t, f, f.variant)
				} else {
					f = newPVMFixture(t, true)
				}
				ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
				defer cancel()
				orderStore := postgresql.NewSandboxOrders(f.db)
				orders := usecase.NewOrders(orderStore)
				buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
				repository := postgresql.NewPayments(f.db)
				var order *entities.Order
				var err error
				if withPromo {
					orders, buyer = commerceFixture(t, f)
					promo := commerceCampaign(t, f, "RACE-CAPTURE", 100, nil, false)
					q := pickCommerce(t, orders, buyer, f.owner, f.variant, promo.Campaign.Code)
					order, err = orders.CheckoutWithQuote(ctx, f.owner, nil, q.Token, "promo-payment-race-request")
				} else {
					_, err = buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
					pvmCheck(t, err)
					order, err = orders.Checkout(ctx, f.owner)
				}
				pvmCheck(t, err)
				a, err := repository.Begin(ctx, f.owner, order.ID(), strings.Repeat("c", 32), "return")
				pvmCheck(t, err)
				var heldStock int
				pvmCheck(t, f.db.GetContext(ctx, &heldStock, "SELECT stock FROM product_variants WHERE id=$1", f.variant))
				event := payments.ProviderPayment{ID: "race-payment", CapturedAt: a.Created, Amount: a.Amount, Status: "succeeded"}
				paymentDone, releaseDone := make(chan error, 1), make(chan error, 1)
				pay := func() { paymentDone <- repository.Apply(ctx, a, event) }
				release := func(entered chan<- struct{}, proceed <-chan struct{}) {
					_, err := orderStore.WithinOrder(ctx, f.owner, order.ID(), func(o *entities.Order) error {
						if entered != nil {
							close(entered)
							select {
							case <-proceed:
							case <-ctx.Done():
								return ctx.Err()
							}
						}
						if o.Status() == "paid" {
							return nil
						}
						if expiry {
							return o.Expire(o.CancelBefore())
						}
						return o.Cancel(a.Created)
					})
					releaseDone <- err
				}
				if paymentFirst {
					// Hold only the attempt row. The payment must acquire the order
					// row before it can wait on this barrier.
					barrier, err := f.db.BeginTxx(ctx, nil)
					pvmCheck(t, err)
					defer barrier.Rollback()
					var id string
					pvmCheck(t, barrier.GetContext(ctx, &id, "SELECT id FROM payment_attempts WHERE id=$1 FOR UPDATE", a.ID))
					go pay()
					for {
						probe, err := f.db.BeginTxx(ctx, nil)
						pvmCheck(t, err)
						var id int64
						err = probe.GetContext(ctx, &id, "SELECT id FROM orders WHERE id=$1 FOR UPDATE NOWAIT", order.ID())
						_ = probe.Rollback()
						var lock *pq.Error
						if errors.As(err, &lock) && lock.Code == "55P03" {
							break
						}
						pvmCheck(t, err)
						time.Sleep(5 * time.Millisecond)
					}
					go release(nil, nil)
					pvmCheck(t, barrier.Commit())
				} else {
					entered, proceed := make(chan struct{}), make(chan struct{})
					go release(entered, proceed)
					select {
					case <-entered:
					case err := <-releaseDone:
						t.Fatal(err)
					case <-ctx.Done():
						t.Fatal(ctx.Err())
					}
					go pay()
					close(proceed)
				}
				pvmCheck(t, <-paymentDone)
				pvmCheck(t, <-releaseDone)
				final, err := orders.Get(ctx, f.owner, order.ID())
				pvmCheck(t, err)
				current, err := repository.Current(ctx, f.owner, order.ID())
				pvmCheck(t, err)
				if withPromo {
					want := "released"
					if paymentFirst {
						want = "consumed"
					}
					redemptionState(t, f, order.ID(), want)
				}
				if active {
					if paymentFirst {
						assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
					} else {
						assertOrderInventory(t, f, f.variant, 1, 0, 0, 2, "released")
					}
					if count(t, f.db, "order_reservations") != 0 {
						t.Fatal("active hold duplicated in legacy reservations")
					}
				}
				wantLegacy := 1
				if active {
					wantLegacy = 0
				}
				var stock, reserved, refunds, transitions int
				pvmCheck(t, f.db.GetContext(ctx, &stock, "SELECT stock FROM product_variants WHERE id=$1", f.variant))
				pvmCheck(t, f.db.GetContext(ctx, &refunds, "SELECT count(*) FROM payment_refunds WHERE payment_id=$1", a.ID))
				pvmCheck(t, f.db.GetContext(ctx, &transitions, "SELECT count(*) FROM payment_operations WHERE payment_id=$1 AND operation=$2", a.ID, current.Status))
				if paymentFirst {
					pvmCheck(t, f.db.GetContext(ctx, &reserved, "SELECT count(*) FROM order_reservations WHERE order_id=$1 AND consumed_at IS NOT NULL AND released_at IS NULL", order.ID()))
					if final.Status() != "paid" || current.Status != "succeeded" || stock != heldStock || reserved != wantLegacy || refunds != 0 || transitions != 1 {
						t.Fatalf("unexpected paid outcome: %s %s stock=%d reserved=%d refunds=%d transitions=%d", final.Status(), current.Status, stock, reserved, refunds, transitions)
					}
				} else {
					pvmCheck(t, f.db.GetContext(ctx, &reserved, "SELECT count(*) FROM order_reservations WHERE order_id=$1 AND released_at IS NOT NULL AND consumed_at IS NULL", order.ID()))
					status := "cancelled"
					if expiry {
						status = "expired"
					}
					if final.Status() != status || current.Status != "late_succeeded" || stock != heldStock+1 || reserved != wantLegacy || refunds != 1 || transitions != 1 {
						t.Fatalf("unexpected release outcome: %s %s stock=%d reserved=%d refunds=%d transitions=%d", final.Status(), current.Status, stock, reserved, refunds, transitions)
					}
				}
			})
		}
	}
}

func TestPostgresPaymentRecoveryAudit(t *testing.T) {
	testPaymentRecoveryAudit(t, false)
}

func TestPostgresPromocodeCommerceRecovery(t *testing.T) {
	testPaymentRecoveryAudit(t, true)
}

func testPaymentRecoveryAudit(t *testing.T, withPromo bool) {
	if os.Getenv("TEST_DISPOSABLE_PAYMENT_ROLES") != "1" {
		t.Skip("requires a disposable PostgreSQL cluster for role provisioning")
	}
	f := newPVMFixture(t, true)
	ctx := t.Context()
	admin := postgresql.NewPayments(f.db)
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	var order *entities.Order
	var err error
	if withPromo {
		orders, buyer = commerceFixture(t, f)
		promo := commerceCampaign(t, f, "PROMO-RECOVERY", 100, nil, false)
		q := pickCommerce(t, orders, buyer, f.owner, f.variant, promo.Campaign.Code)
		order, err = orders.CheckoutWithQuote(ctx, f.owner, nil, q.Token, "promo-recovery-request")
	} else {
		_, err = buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
		pvmCheck(t, err)
		order, err = orders.Checkout(ctx, f.owner)
	}
	pvmCheck(t, err)
	a, err := admin.Begin(ctx, f.owner, order.ID(), strings.Repeat("d", 32), "return")
	pvmCheck(t, err)
	pvmCheck(t, admin.Freeze(ctx, a.ID, false, a.Claim, false))
	if err := admin.RequestRecovery(ctx, a.ID, "verified-object"); err == nil {
		t.Fatal("superuser unexpectedly authorized to submit")
	}

	if !withPromo {
		exec(t, f.db, "UPDATE deployment_mode SET demo=true WHERE singleton")
	}
	var schema string
	pvmCheck(t, f.db.Get(&schema, "SELECT current_schema()"))
	const login = "payment_qa_operator"
	exec(t, f.db, "CREATE ROLE srez_payment_recovery NOLOGIN")
	t.Cleanup(func() { exec(t, f.db, "DROP ROLE srez_payment_recovery") })
	exec(t, f.db, "CREATE ROLE "+login+" LOGIN PASSWORD 'synthetic-only'")
	t.Cleanup(func() {
		exec(t, f.db, "DROP OWNED BY "+login)
		exec(t, f.db, "DROP ROLE "+login)
	})
	exec(t, f.db, "GRANT USAGE ON SCHEMA "+pq.QuoteIdentifier(schema)+" TO "+login)
	exec(t, f.db, "GRANT EXECUTE ON FUNCTION "+pq.QuoteIdentifier(schema)+".request_sandbox_payment_recovery(TEXT,TEXT) TO srez_payment_recovery")
	t.Cleanup(func() {
		exec(t, f.db, "REVOKE EXECUTE ON FUNCTION "+pq.QuoteIdentifier(schema)+".request_sandbox_payment_recovery(TEXT,TEXT) FROM srez_payment_recovery")
	})
	u, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	pvmCheck(t, err)
	u.User = url.UserPassword(login, "synthetic-only")
	query := u.Query()
	query.Set("search_path", schema)
	u.RawQuery = query.Encode()
	db, err := sqlx.ConnectContext(ctx, "postgres", u.String())
	pvmCheck(t, err)
	defer db.Close()
	store := postgresql.NewPayments(db)
	if err := store.RequestRecovery(ctx, a.ID, "verified-object"); err == nil {
		t.Fatal("login without operator grant unexpectedly authorized")
	}
	exec(t, f.db, "GRANT srez_payment_recovery TO "+login)
	pvmCheck(t, store.RequestRecovery(ctx, a.ID, "verified-object"))
	pvmCheck(t, store.RequestRecovery(ctx, a.ID, "verified-object"))
	if count(t, f.db, "sandbox_payment_recovery_requests") != 1 {
		t.Fatal("duplicate recovery request")
	}
	for _, statement := range []string{
		"SELECT * FROM payment_attempts",
		"UPDATE payment_attempts SET status='succeeded'",
		"UPDATE inventory_balances SET on_hand=0",
		"DELETE FROM sandbox_payment_recovery_requests",
		"DELETE FROM payment_recovery_audit",
	} {
		if _, err := db.Exec(statement); err == nil {
			t.Fatalf("forbidden recovery grant: %s", statement)
		}
	}
	request, err := admin.ClaimRecovery(ctx)
	pvmCheck(t, err)
	if request == nil || request.Candidate != "verified-object" {
		t.Fatal("request was not claimed")
	}
	if second, err := admin.ClaimRecovery(ctx); err != nil || second != nil {
		t.Fatal("active request claimed again", err)
	}
	evidence := payments.ProviderPayment{ID: "verified-object", ShopID: "123", OrderID: fmt.Sprint(a.OrderID), AttemptID: a.ID, Amount: a.Amount, Status: "succeeded", Test: true}
	exec(t, f.db, "REVOKE srez_payment_recovery FROM "+login)
	pvmCheck(t, admin.FinishRecovery(ctx, *request, &evidence))
	if count(t, f.db, "payment_recovery_audit") != 0 {
		t.Fatal("proof persisted after the operator grant was revoked")
	}
	exec(t, f.db, "UPDATE sandbox_payment_recovery_requests SET created_at=clock_timestamp()-interval '2 minutes'")
	exec(t, f.db, "GRANT srez_payment_recovery TO "+login)
	pvmCheck(t, store.RequestRecovery(ctx, a.ID, "verified-object"))
	request, err = admin.ClaimRecovery(ctx)
	pvmCheck(t, err)
	if request == nil {
		t.Fatal("no recovery claim after resubmission")
	}
	pvmCheck(t, admin.FinishRecovery(ctx, *request, &evidence))
	if err := admin.FinishRecovery(ctx, *request, &evidence); !errors.Is(err, payments.ErrNotFound) {
		t.Fatal("replayed completion", err)
	}
	var actor string
	pvmCheck(t, f.db.Get(&actor, "SELECT operator_login FROM payment_recovery_audit WHERE payment_id=$1 AND provider_id=$2", a.ID, evidence.ID))
	if actor != login {
		t.Fatal("audit did not record the authenticated database login", actor)
	}
	view, err := admin.Current(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if view.ProviderID != evidence.ID || view.Status != "manual_review" {
		t.Fatal("binding must schedule normal reconciliation without changing status", view)
	}
	abandoned, err := admin.Due(ctx)
	pvmCheck(t, err)
	if len(abandoned) != 1 {
		t.Fatal("expected a lease to survive worker interruption")
	}
	exec(t, f.db, `UPDATE payment_attempts SET lease_until=clock_timestamp() WHERE id=$1`, a.ID)
	evidence.CapturedAt = a.Created
	restarted := payments.New(postgresql.NewPayments(f.db), recoveryProvider{result: evidence}, "", evidence.ShopID).ReconciliationOnly()
	workerCtx, stop := context.WithTimeout(ctx, 3*time.Second)
	t.Cleanup(stop)
	done := make(chan struct{})
	workerErrors := make(chan error, 1)
	go func() {
		defer close(done)
		restarted.Run(workerCtx, func(err error) {
			select {
			case workerErrors <- err:
			default:
			}
		})
	}()
	t.Cleanup(func() { stop(); <-done })
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case err := <-workerErrors:
			t.Fatal(err)
		case <-workerCtx.Done():
			t.Fatal("restarted reconciliation-only worker did not settle the recovered attempt")
		case <-ticker.C:
		}
		active, err := admin.Current(ctx, f.owner, order.ID())
		pvmCheck(t, err)
		if active.Status == "succeeded" {
			if withPromo {
				redemptionState(t, f, order.ID(), "consumed")
			}
			break
		}
	}

}

type recoveryProvider struct {
	payments.PaymentProvider
	result payments.ProviderPayment
}

func (p recoveryProvider) Payment(context.Context, string) (payments.ProviderPayment, error) {
	return p.result, nil
}
