package postgresql_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"srez/internal/devseed"
	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func inventorySandboxFixture(t *testing.T) pvmFixture {
	t.Helper()
	return inventoryActivationFixture(t, "srez_payments_sandbox")
}

func inventoryActivationFixture(t *testing.T, expectedDatabase string) pvmFixture {
	t.Helper()
	if os.Getenv("TEST_DISPOSABLE_ACTIVE_INVENTORY") != "1" {
		t.Skip("requires explicit disposable inventory activation")
	}
	f := newPVMFixture(t, true)
	var database, schema string
	pvmCheck(t, f.db.Get(&database, "SELECT current_database()"))
	pvmCheck(t, f.db.Get(&schema, "SELECT current_schema()"))
	if database != expectedDatabase || !strings.HasPrefix(schema, "catalog_test_") {
		t.Fatal("only the disposable sandbox schema can enable inventory in tests")
	}
	exec(t, f.db, "ALTER TABLE inventory_balances DROP CONSTRAINT inventory_phase_4a_no_activation")
	return f
}

func enableSyntheticInventory(t *testing.T, f pvmFixture, variant int64) {
	t.Helper()
	exec(t, f.db, `
 INSERT INTO inventory_balances(brand_id,product_id,color_id,variant_id,on_hand,held,allocated,version,activated_at)
 SELECT p.brand_id,p.id,c.id,v.id,v.stock,0,0,1,clock_timestamp()
 FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id
 JOIN products p ON p.id=c.product_id WHERE v.id=$1`, variant)
}

func assertOrderInventory(t *testing.T, f pvmFixture, variant int64, onHand, held, allocated, moves int, state string) {
	t.Helper()
	var got struct {
		OnHand    int `db:"on_hand"`
		Held      int `db:"held"`
		Allocated int `db:"allocated"`
		Stock     int `db:"stock"`
	}
	pvmCheck(t, f.db.Get(&got, `SELECT on_hand,held,allocated,stock FROM inventory_balances b
 JOIN product_variants v ON v.id=b.variant_id WHERE v.id=$1`, variant))
	if got.OnHand != onHand || got.Held != held || got.Allocated != allocated || got.Stock != onHand-held-allocated {
		t.Fatalf("inventory projection: %+v", got)
	}
	var recorded int
	pvmCheck(t, f.db.Get(&recorded, "SELECT count(*) FROM inventory_movements WHERE variant_id=$1", variant))
	if recorded != moves {
		t.Fatalf("movements=%d, want %d", recorded, moves)
	}
	var states []string
	pvmCheck(t, f.db.Select(&states, "SELECT state FROM inventory_obligations WHERE variant_id=$1 ORDER BY order_item_id", variant))
	if (state == "" && len(states) != 0) || (state != "" && (len(states) != 1 || states[0] != state)) {
		t.Fatalf("obligations=%v, want %s", states, state)
	}
}

func TestPostgresOrderInventoryMixedMultiBrand(t *testing.T) {
	for _, outcome := range []string{"paid", "expired", "cancelled"} {
		t.Run(outcome, func(t *testing.T) {
			f := inventorySandboxFixture(t)
			ctx := t.Context()
			shop := usecase.NewShopping(postgresql.NewShopping(f.db))
			orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
			pvmCheck(t, devseed.Apply(ctx, f.db))
			var second, legacyStock int64
			pvmCheck(t, f.db.Get(&second, `SELECT v.id FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id
 JOIN products p ON p.id=c.product_id WHERE p.brand_id<>$1 AND v.stock>0 ORDER BY v.id LIMIT 1`, f.brand))
			pvmCheck(t, f.db.Get(&legacyStock, "SELECT stock FROM product_variants WHERE id=$1", second))
			enableSyntheticInventory(t, f, f.variant)
			for _, variant := range []int64{second, f.variant} {
				_, err := shop.ChangeCart(ctx, f.owner, variant, 1, true)
				pvmCheck(t, err)
			}
			order, err := orders.Checkout(ctx, f.owner)
			pvmCheck(t, err)
			if count(t, f.db, "order_reservations") != 1 || count(t, f.db, "brand_orders") != 2 || len(order.Lines()) != 2 {
				t.Fatal("expected one legacy line and one active line in a mixed order")
			}
			assertOrderInventory(t, f, f.variant, 1, 1, 0, 1, "held")
			var consumed, released bool
			switch outcome {
			case "paid":
				repo := postgresql.NewPayments(f.db)
				a, err := repo.Begin(ctx, f.owner, order.ID(), strings.Repeat("a", 32), "return")
				pvmCheck(t, err)
				// Successful provider capture predates the now-passed deadline.
				exec(t, f.db, `UPDATE orders SET created_at=created_at-interval '16 minutes',
 cancel_before=cancel_before-interval '16 minutes' WHERE id=$1`, order.ID())
				exec(t, f.db, `UPDATE payment_attempts SET created_at=created_at-interval '2 minutes' WHERE id=$1`, a.ID)
				a, err = repo.Current(ctx, f.owner, order.ID())
				pvmCheck(t, err)
				event := payments.ProviderPayment{ID: "confirmed-mixed", Amount: a.Amount, Status: "succeeded", CapturedAt: a.Created.Add(time.Second)}
				exec(t, f.db, "UPDATE payment_attempts SET next_check_at=clock_timestamp() WHERE id=$1", a.ID)
				old, err := repo.Due(ctx)
				pvmCheck(t, err)
				if len(old) != 1 {
					t.Fatal("missing initial worker claim")
				}
				exec(t, f.db, "UPDATE payment_attempts SET lease_until=clock_timestamp() WHERE id=$1", a.ID)
				current, err := repo.Due(ctx)
				pvmCheck(t, err)
				if len(current) != 1 {
					t.Fatal("missing replacement claim")
				}
				pvmCheck(t, repo.Apply(ctx, old[0], event))
				assertOrderInventory(t, f, f.variant, 1, 1, 0, 1, "held")
				pvmCheck(t, repo.Apply(ctx, current[0], event))
				pvmCheck(t, repo.Apply(ctx, current[0], event))
				assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
				refund, err := repo.BeginRefund(ctx, order.ID(), "operator-mixed-refund", 0)
				pvmCheck(t, err)
				pvmCheck(t, repo.ApplyRefund(ctx, refund, payments.ProviderRefund{ID: "confirmed-refund", PaymentID: event.ID, Amount: refund.Amount, Status: "succeeded"}))
				assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
				legacyStock--
			case "expired":
				n, err := orders.Expire(ctx, order.CancelBefore(), 10)
				pvmCheck(t, err)
				if n != 1 {
					t.Fatal(n)
				}
				assertOrderInventory(t, f, f.variant, 1, 0, 0, 2, "released")
			case "cancelled":
				exec(t, f.db, "UPDATE brands SET status='suspended' WHERE id=$1", f.brand)
				_, err = orders.Cancel(ctx, f.owner, order.ID())
				pvmCheck(t, err)
				_, err = orders.Cancel(ctx, f.owner, order.ID())
				pvmCheck(t, err)
				assertOrderInventory(t, f, f.variant, 1, 0, 0, 2, "released")
			}
			saved, err := orders.Get(ctx, f.owner, order.ID())
			pvmCheck(t, err)
			var got int64
			pvmCheck(t, f.db.Get(&got, "SELECT stock FROM product_variants WHERE id=$1", second))
			pvmCheck(t, f.db.QueryRow("SELECT consumed_at IS NOT NULL,released_at IS NOT NULL FROM order_reservations").Scan(&consumed, &released))
			if saved.Status() != outcome || got != legacyStock || consumed != (outcome == "paid") || released != (outcome != "paid") {
				t.Fatalf("outcome=%s legacy stock=%d consumed=%t released=%t", saved.Status(), got, consumed, released)
			}
		})
	}
}

func TestPostgresOrderInventoryCheckoutRollback(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := t.Context()
	second, err := f.m.CreateVariant(ctx, f.owner, f.product, f.color, "M", 1, "")
	pvmCheck(t, err)
	enableSyntheticInventory(t, f, f.variant)
	enableSyntheticInventory(t, f, second.ID())
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	for _, v := range []int64{f.variant, second.ID()} {
		_, err = buyer.ChangeCart(ctx, f.owner, v, 1, true)
		pvmCheck(t, err)
	}
	exec(t, f.db, fmt.Sprintf("ALTER TABLE inventory_movements ADD CONSTRAINT qa_fail_batch CHECK (variant_id<>%d)", second.ID()))
	if _, err = orders.Checkout(ctx, f.owner); err == nil {
		t.Fatal("expected checkout to fail at second movement")
	}
	for _, v := range []int64{f.variant, second.ID()} {
		assertOrderInventory(t, f, v, 1, 0, 0, 0, "")
	}
	if count(t, f.db, "orders") != 0 || count(t, f.db, "cart_items") != 2 || count(t, f.db, "order_items") != 0 {
		t.Fatal("partial checkout persisted")
	}
}

func TestPostgresOrderInventoryConcurrentCheckoutAndStockPatch(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	enableSyntheticInventory(t, f, f.variant)
	other := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "inventory_checkout_competitor")
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	for _, uid := range []int64{f.owner, other} {
		_, err := buyer.ChangeCart(ctx, uid, f.variant, 1, true)
		pvmCheck(t, err)
	}
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	gate, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer gate.Rollback()
	var id int64
	pvmCheck(t, gate.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
	outcomes, started := make(chan error, 3), make(chan struct{}, 3)
	for _, uid := range []int64{f.owner, other} {
		go func() { started <- struct{}{}; _, err := orders.Checkout(ctx, uid); outcomes <- err }()
	}
	go func() {
		started <- struct{}{}
		stock := int64(4)
		_, err := f.m.ChangeVariant(ctx, f.owner, f.product, f.color, f.variant, usecase.VariantPatch{Stock: &stock})
		outcomes <- err
	}()
	for range 3 {
		<-started
	}
	pvmCheck(t, gate.Commit())
	var success, insufficient, bypass int
	for range 3 {
		switch err := <-outcomes; {
		case err == nil:
			success++
		case errors.Is(err, usecase.ErrInsufficientStock):
			insufficient++
		case errors.Is(err, usecase.ErrInventoryConflict):
			bypass++
		default:
			t.Fatal(err)
		}
	}
	if success != 1 || insufficient != 1 || bypass != 1 {
		t.Fatalf("success=%d insufficient=%d bypass=%d", success, insufficient, bypass)
	}
	assertOrderInventory(t, f, f.variant, 1, 1, 0, 1, "held")
}

func TestPostgresOrderInventoryDemoIsolation(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := t.Context()
	active := f.variant
	enableSyntheticInventory(t, f, active)
	legacy, err := f.m.CreateVariant(ctx, f.owner, f.product, f.color, "M", 1, "")
	pvmCheck(t, err)
	exec(t, f.db, "UPDATE deployment_mode SET demo=true WHERE singleton")
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	_, err = buyer.ChangeCart(ctx, f.owner, active, 1, true)
	pvmCheck(t, err)
	if _, err := orders.Checkout(ctx, f.owner); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("demo checkout accessed an active balance outside the synthetic lane", err)
	}
	assertOrderInventory(t, f, active, 1, 0, 0, 0, "")
	cart, err := buyer.Cart(ctx, f.owner)
	pvmCheck(t, err)
	pvmCheck(t, buyer.RemoveCartItem(ctx, f.owner, cart.Items[0].ID))
	_, err = buyer.ChangeCart(ctx, f.owner, legacy.ID(), 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	var marked bool
	pvmCheck(t, f.db.Get(&marked, "SELECT is_demo AND payment_sandbox FROM orders WHERE id=$1", order.ID()))
	if !marked || count(t, f.db, "order_reservations") != 1 {
		t.Fatal("existing demo checkout must continue through its legacy reservation")
	}
}

func TestPostgresOrderInventoryCheckoutVsCorrection(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	enableSyntheticInventory(t, f, f.variant)
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	_, err := buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	correction := inventoryCommand(f.brand, f.variant, 80, entities.InventoryCorrect, 1, 0, 0)
	barrier, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer barrier.Rollback()
	var id int64
	pvmCheck(t, barrier.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
	ready := make(chan struct{}, 2)
	checkedOut, corrected := make(chan error, 1), make(chan error, 1)
	go func() { ready <- struct{}{}; _, err := orders.Checkout(ctx, f.owner); checkedOut <- err }()
	go func() {
		ready <- struct{}{}
		_, err := f.m.CorrectActiveInventory(ctx, f.owner, correction)
		corrected <- err
	}()
	<-ready
	<-ready
	pvmCheck(t, barrier.Commit())
	checkoutErr, correctionErr := <-checkedOut, <-corrected
	switch {
	case checkoutErr == nil && errors.Is(correctionErr, usecase.ErrInventoryConflict):
		assertOrderInventory(t, f, f.variant, 1, 1, 0, 1, "held")
	case correctionErr == nil && errors.Is(checkoutErr, usecase.ErrInsufficientStock):
		assertOrderInventory(t, f, f.variant, 0, 0, 0, 1, "")
	default:
		t.Fatalf("checkout=%v, correction=%v", checkoutErr, correctionErr)
	}
}

func TestPostgresOrderInventoryTwoActiveBrands(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := t.Context()
	pvmCheck(t, devseed.Apply(ctx, f.db))
	var other, stock int64
	pvmCheck(t, f.db.QueryRow(`SELECT v.id,v.stock FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id
 JOIN products p ON p.id=c.product_id WHERE p.brand_id<>$1 AND v.stock>0 ORDER BY v.id LIMIT 1`, f.brand).Scan(&other, &stock))
	shop := usecase.NewShopping(postgresql.NewShopping(f.db))
	for _, v := range []int64{f.variant, other} {
		enableSyntheticInventory(t, f, v)
		_, err := shop.ChangeCart(ctx, f.owner, v, 1, true)
		pvmCheck(t, err)
	}
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	assertOrderInventory(t, f, f.variant, 1, 1, 0, 1, "held")
	assertOrderInventory(t, f, other, int(stock), 1, 0, 1, "held")
	if count(t, f.db, "order_reservations") != 0 || count(t, f.db, "brand_orders") != 2 {
		t.Fatal("two active warehouses unexpectedly used a legacy hold")
	}
	repo := postgresql.NewPayments(f.db)
	attempt, err := repo.Begin(ctx, f.owner, order.ID(), strings.Repeat("a", 32), "return")
	pvmCheck(t, err)
	event := payments.ProviderPayment{ID: "two-brands", Amount: attempt.Amount, Status: "succeeded", CapturedAt: attempt.Created}
	pvmCheck(t, repo.Apply(ctx, attempt, event))
	assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
	assertOrderInventory(t, f, other, int(stock), 0, 1, 2, "allocated")
}

func TestPostgresOrderInventoryOrdinaryExecutionBoundary(t *testing.T) {
	if os.Getenv("TEST_DISPOSABLE_ORDINARY_INVENTORY") != "1" {
		t.Skip("run separately in the disposable ordinary inventory database")
	}
	f := inventoryActivationFixture(t, "postgres")
	ctx := t.Context()
	enableSyntheticInventory(t, f, f.variant)
	shop := usecase.NewShopping(postgresql.NewShopping(f.db))
	_, err := shop.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	sandbox := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	if _, err := sandbox.Checkout(ctx, f.owner); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("sandbox checkout reached ordinary active inventory", err)
	}
	assertOrderInventory(t, f, f.variant, 1, 0, 0, 0, "")
	normal := usecase.NewOrders(postgresql.NewOrders(f.db))
	order, err := normal.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	assertOrderInventory(t, f, f.variant, 1, 1, 0, 1, "held")
	_, err = normal.Cancel(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	assertOrderInventory(t, f, f.variant, 1, 0, 0, 2, "released")
}

func TestPostgresOrderInventoryCatalogDeletionRace(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	enableSyntheticInventory(t, f, f.variant)
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	_, err := buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	barrier, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer barrier.Rollback()
	var id int64
	pvmCheck(t, barrier.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
	ready := make(chan struct{}, 2)
	checkedOut, deleted := make(chan error, 1), make(chan error, 1)
	go func() { ready <- struct{}{}; _, err := orders.Checkout(ctx, f.owner); checkedOut <- err }()
	go func() { ready <- struct{}{}; deleted <- f.m.DeleteVariant(ctx, f.owner, f.product, f.color, f.variant) }()
	<-ready
	<-ready
	pvmCheck(t, barrier.Commit())
	pvmCheck(t, <-checkedOut)
	if err := <-deleted; !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("catalog mutation did not respect the balance reference", err)
	}
	assertOrderInventory(t, f, f.variant, 1, 1, 0, 1, "held")
}

func TestPostgresOrderInventoryProjectionMismatchRollsBack(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := t.Context()
	enableSyntheticInventory(t, f, f.variant)
	exec(t, f.db, "UPDATE product_variants SET stock=2 WHERE id=$1", f.variant)
	shop := usecase.NewShopping(postgresql.NewShopping(f.db))
	_, err := shop.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	if _, err := orders.Checkout(ctx, f.owner); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("checkout attempted to repair divergent stock", err)
	}
	var held, version, stock int64
	pvmCheck(t, f.db.QueryRow("SELECT held,version,stock FROM inventory_balances b JOIN product_variants v ON v.id=b.variant_id").Scan(&held, &version, &stock))
	if held != 0 || version != 1 || stock != 2 || count(t, f.db, "orders") != 0 ||
		count(t, f.db, "inventory_obligations") != 0 || count(t, f.db, "inventory_movements") != 0 {
		t.Fatal("failed checkout modified divergent inventory")
	}
}
