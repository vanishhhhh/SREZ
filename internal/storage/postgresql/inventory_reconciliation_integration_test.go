package postgresql_test

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func inventoryApprovalFixture(t *testing.T) pvmFixture {
	t.Helper()
	if os.Getenv("TEST_INVENTORY_QA_ROLE") != "1" {
		t.Skip("requires disposable QA database with a non-superuser activation role")
	}
	f := newPVMFixture(t, true)
	var allowed bool
	pvmCheck(t, f.db.Get(&allowed, "SELECT inventory_qa_activation_allowed()"))
	if !allowed {
		t.Fatal("test QA database lacks activation capability")
	}
	return f
}

func inventoryApproval(f pvmFixture, snapshot string, seq, quantity int64) usecase.InventoryApproval {
	cmd := inventoryCommand(f.brand, f.variant, seq, entities.InventoryInitialize, 0, 0, quantity)
	cmd.Reason = "opening_adjustment"
	return usecase.InventoryApproval{Command: cmd, Snapshot: snapshot, ConfirmHeld: true, ConfirmOrders: true, ConfirmDelta: true}
}

func TestPostgresInventoryReconciliationDrainAndApproval(t *testing.T) {
	f := inventoryApprovalFixture(t)
	ctx := t.Context()
	review := func(uid int64) usecase.InventoryReconciliation {
		t.Helper()
		view, err := f.m.InventoryReconciliation(ctx, uid, f.brand, f.variant)
		pvmCheck(t, err)
		return view
	}
	initial := review(f.owner)
	if initial.CanApprove {
		t.Fatal("SQL capability is insufficient without runtime opt-in")
	}
	if _, err := f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, initial.Snapshot, 1, 4)); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("runtime gate was bypassed", err)
	}
	// Even a role with QA capability needs the transaction-specific activation path.
	if _, err := f.db.Exec(`
 INSERT INTO inventory_balances (brand_id,product_id,color_id,variant_id,on_hand,held,allocated,version,activated_at)
 VALUES ($1,$2,$3,$4,1,0,0,1,now())`, f.brand, f.product, f.color, f.variant); err == nil {
		t.Fatal("raw activation accepted without transaction gate")
	}
	f.m.EnableInventoryQA()
	ownerView := review(f.owner)
	if !ownerView.CanApprove || ownerView.LegacyAvailable != 1 {
		t.Fatal(ownerView)
	}

	editor := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "inventory_approval_editor")
	_, err := f.m.Invite(ctx, f.owner, f.brand, "inventory_approval_editor", "editor")
	pvmCheck(t, err)
	_, err = f.m.Invitation(ctx, editor, f.brand, true)
	pvmCheck(t, err)
	if review(editor).CanApprove {
		t.Fatal("editor can approve reconciliation")
	}
	if _, err = f.m.ApproveInventory(ctx, editor, inventoryApproval(f, ownerView.Snapshot, 1, 4)); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("editor bypassed approval boundary", err)
	}
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewOrders(f.db))
	_, err = shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	held := review(f.owner)
	if held.CanApprove || held.LegacyHeld != 1 {
		t.Fatal(held)
	}
	if _, err = f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, held.Snapshot, 2, 4)); !errors.Is(err, usecase.ErrInventoryDrainRequired) {
		t.Fatal("active legacy reservation was bypassed", err)
	}
	n, err := orders.Expire(ctx, order.CancelBefore(), 10)
	pvmCheck(t, err)
	if n != 1 {
		t.Fatal(n)
	}
	if _, err = f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, ownerView.Snapshot, 3, 4)); !errors.Is(err, usecase.ErrInventoryReviewChanged) {
		t.Fatal("net-zero legacy stock changes did not invalidate confirmation", err)
	}
	drained := review(f.owner)
	approval := inventoryApproval(f, drained.Snapshot, 4, 4)
	approval.ConfirmOrders = false
	if _, err = f.m.ApproveInventory(ctx, f.owner, approval); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatal("missing explicit confirmation was accepted", err)
	}
	approval.ConfirmOrders = true
	exec(t, f.db, "ALTER TABLE inventory_movements ADD CONSTRAINT qa_approval_journal_rollback CHECK (reason_code <> 'opening_adjustment')")
	if _, err = f.m.ApproveInventory(ctx, f.owner, approval); err == nil {
		t.Fatal("expected journal failure")
	}
	if count(t, f.db, "inventory_balances") != 0 || count(t, f.db, "inventory_movements") != 0 {
		t.Fatal("approval partially committed")
	}
	auditStock(t, f, 1)
	exec(t, f.db, "ALTER TABLE inventory_movements DROP CONSTRAINT qa_approval_journal_rollback")
	applied, err := f.m.ApproveInventory(ctx, f.owner, approval)
	pvmCheck(t, err)
	if !applied {
		t.Fatal("owner approval was not applied")
	}
	applied, err = f.m.ApproveInventory(ctx, f.owner, approval)
	pvmCheck(t, err)
	if applied || count(t, f.db, "inventory_movements") != 1 || count(t, f.db, "order_reservations") != 1 || count(t, f.db, "inventory_obligations") != 0 {
		t.Fatal("approval replay or legacy preservation failed")
	}
	changed := approval
	changed.Command.Quantity++
	if _, err = f.m.ApproveInventory(ctx, f.owner, changed); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("conflicting approval reused a source key", err)
	}
	active := review(editor)
	if !active.Active || !active.CanAdjust || active.OpeningDelta == nil || *active.OpeningDelta != 3 {
		t.Fatal(active)
	}
	auditStock(t, f, 4)
	adjust := inventoryCommand(f.brand, f.variant, 5, entities.InventoryReplenish, 1, 0, 2)
	adjust.Reason = "supplier_receipt"
	_, err = f.m.AdjustInventory(ctx, editor, adjust)
	pvmCheck(t, err)
	_, err = f.m.AdjustInventory(ctx, editor, adjust)
	pvmCheck(t, err)
	auditStock(t, f, 6)
	correction := inventoryCommand(f.brand, f.variant, 6, entities.InventoryCorrect, 1, 0, 1)
	correction.Reason = "physical_count"
	if _, err = f.m.AdjustInventory(ctx, editor, correction); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("stale adjustment accepted", err)
	}
	correction.ExpectedVersion = 2
	_, err = f.m.AdjustInventory(ctx, editor, correction)
	pvmCheck(t, err)
	auditStock(t, f, 1)
	pvmCheck(t, f.m.ChangeStaffGrants(ctx, f.owner, f.brand, editor, []string{"support"}))
	if review(editor).CanAdjust {
		t.Fatal("support can adjust physical stock")
	}
	if _, err = f.m.AdjustInventory(ctx, editor, correction); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("revoked permission reused an idempotency key", err)
	}
	other, err := f.m.CreateBrand(ctx, editor, "Other warehouse", "other-warehouse")
	pvmCheck(t, err)
	if _, err = f.m.InventoryReconciliation(ctx, editor, other.ID(), f.variant); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("cross-brand reconciliation was visible", err)
	}
	t.Run("mixed accounting group and filtered size snapshots", func(t *testing.T) {
		_, err := f.m.CreateVariant(ctx, f.owner, f.product, f.color, "XL", 8, "XL-legacy")
		pvmCheck(t, err)
		read := func(filter string) usecase.InventoryGroup {
			page, err := f.m.InventoryGroups(ctx, editor, f.brand, f.color, usecase.InventoryQuery{Limit: 20, Reconciliation: filter}, "")
			pvmCheck(t, err)
			if len(page.Items) != 1 || page.Filtered != (filter != "") {
				t.Fatal(page)
			}
			return page.Items[0]
		}
		mixed := read("")
		if mixed.Count != 2 || mixed.Active != 1 || mixed.Available != "9" || len(mixed.Sizes) != 2 || mixed.Sizes[0].OnHand == nil || mixed.Sizes[1].OnHand != nil {
			t.Fatal(mixed)
		}
		active := read("active")
		if active.Count != 1 || active.Active != 1 || active.Available != "1" || !active.Low {
			t.Fatal(active)
		}
		legacy := read("unreconciled")
		if legacy.Count != 1 || legacy.Active != 0 || legacy.Available != "8" || legacy.Low {
			t.Fatal(legacy)
		}
	})

}

func TestPostgresInventoryReconciliationAgainstPaymentAndCheckout(t *testing.T) {
	f := inventoryApprovalFixture(t)
	f.m.EnableInventoryQA()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	legacy := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	before, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	_, err = shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := legacy.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	p := postgresql.NewPayments(f.db)
	attempt, err := p.Begin(ctx, f.owner, order.ID(), strings.Repeat("a", 32), "return")
	pvmCheck(t, err)
	barrier, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer barrier.Rollback()
	var id int64
	pvmCheck(t, barrier.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
	ready, paid, approved := make(chan struct{}, 2), make(chan error, 1), make(chan error, 1)
	go func() {
		ready <- struct{}{}
		paid <- p.Apply(ctx, attempt, payments.ProviderPayment{ID: "confirmed-legacy", Amount: attempt.Amount, CapturedAt: attempt.Created, Status: "succeeded"})
	}()
	go func() {
		ready <- struct{}{}
		_, err := f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, before.Snapshot, 1, 4))
		approved <- err
	}()
	<-ready
	<-ready
	pvmCheck(t, barrier.Commit())
	pvmCheck(t, <-paid)
	if err = <-approved; !errors.Is(err, usecase.ErrInventoryReviewChanged) {
		t.Fatal("stale review survived checkout/payment serialization", err)
	}
	view, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if view.CanApprove || view.LegacyCommitted != 1 || count(t, f.db, "inventory_obligations") != 0 {
		t.Fatal("historical paid state inferred a new allocation", view)
	}
	if _, err := f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, view.Snapshot, 2, 4)); !errors.Is(err, usecase.ErrInventoryDrainRequired) {
		t.Fatal("consumed legacy reserve did not block activation", err)
	}
}

func TestPostgresInventoryReconciliationCheckoutRace(t *testing.T) {
	f := inventoryApprovalFixture(t)
	f.m.EnableInventoryQA()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	checkout := usecase.NewOrders(postgresql.NewOrders(f.db))
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	_, err := shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	before, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	barrier, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer barrier.Rollback()
	var id int64
	pvmCheck(t, barrier.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
	ready, ordered, activated := make(chan struct{}, 2), make(chan error, 1), make(chan error, 1)
	go func() { ready <- struct{}{}; _, err := checkout.Checkout(ctx, f.owner); ordered <- err }()
	go func() {
		ready <- struct{}{}
		_, err := f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, before.Snapshot, 1, 4))
		activated <- err
	}()
	<-ready
	<-ready
	pvmCheck(t, barrier.Commit())
	pvmCheck(t, <-ordered)
	switch err := <-activated; {
	case err == nil:
		assertOrderInventory(t, f, f.variant, 4, 1, 0, 2, "held")
		if count(t, f.db, "order_reservations") != 0 {
			t.Fatal("activated order also entered legacy reservations")
		}
	case errors.Is(err, usecase.ErrInventoryReviewChanged):
		auditStock(t, f, 0)
		if count(t, f.db, "inventory_balances") != 0 || count(t, f.db, "order_reservations") != 1 {
			t.Fatal("legacy checkout partially crossed the activation boundary")
		}
	default:
		t.Fatal(err)
	}
}

func TestPostgresInventoryReconciliationLatePaymentAfterCatalogDeletion(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	_, err := shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	repo := postgresql.NewPayments(f.db)
	attempt, err := repo.Begin(ctx, f.owner, order.ID(), strings.Repeat("b", 32), "return")
	pvmCheck(t, err)
	_, err = orders.Cancel(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	_, err = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "hide")
	pvmCheck(t, err)
	pvmCheck(t, f.m.DeleteColor(ctx, f.owner, f.product, f.color))
	event := payments.ProviderPayment{ID: "confirmed-after-deletion", Amount: attempt.Amount, CapturedAt: attempt.Created, Status: "succeeded"}
	pvmCheck(t, repo.Apply(ctx, attempt, event))
	pvmCheck(t, repo.Apply(ctx, attempt, event))
	if count(t, f.db, "payment_refunds") != 1 || count(t, f.db, "order_items") != 1 || count(t, f.db, "inventory_obligations") != 0 {
		t.Fatal("late compensation depended on live catalog identity or recreated inventory")
	}
}

func TestPostgresInventoryReconciliationVsLegacyCleanup(t *testing.T) {
	for _, expiry := range []bool{false, true} {
		name := "cancel"
		if expiry {
			name = "expire"
		}
		t.Run(name, func(t *testing.T) {
			f := inventoryApprovalFixture(t)
			f.m.EnableInventoryQA()
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
			orders := usecase.NewOrders(postgresql.NewOrders(f.db))
			_, err := shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
			pvmCheck(t, err)
			order, err := orders.Checkout(ctx, f.owner)
			pvmCheck(t, err)
			review, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
			pvmCheck(t, err)
			barrier, err := f.db.BeginTxx(ctx, nil)
			pvmCheck(t, err)
			defer barrier.Rollback()
			var id int64
			pvmCheck(t, barrier.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
			ready, cleaned, activated := make(chan struct{}, 2), make(chan error, 1), make(chan error, 1)
			go func() {
				ready <- struct{}{}
				if expiry {
					_, err := orders.Expire(ctx, order.CancelBefore(), 10)
					cleaned <- err
				} else {
					_, err := orders.Cancel(ctx, f.owner, order.ID())
					cleaned <- err
				}
			}()
			go func() {
				ready <- struct{}{}
				_, err := f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, review.Snapshot, 1, 4))
				activated <- err
			}()
			<-ready
			<-ready
			pvmCheck(t, barrier.Commit())
			pvmCheck(t, <-cleaned)
			err = <-activated
			if !errors.Is(err, usecase.ErrInventoryDrainRequired) && !errors.Is(err, usecase.ErrInventoryReviewChanged) {
				t.Fatal("approval raced through legacy cleanup without fresh confirmation", err)
			}
			if count(t, f.db, "inventory_balances") != 0 || count(t, f.db, "inventory_obligations") != 0 {
				t.Fatal("legacy cleanup crossed inventory models")
			}
			auditStock(t, f, 1)
			fresh, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
			pvmCheck(t, err)
			_, err = f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, fresh.Snapshot, 2, 4))
			pvmCheck(t, err)
			auditStock(t, f, 4)
		})
	}
}

func TestPostgresInventoryReconciliationDemoGate(t *testing.T) {
	f := inventoryApprovalFixture(t)
	f.m.EnableInventoryQA()
	ctx := t.Context()
	exec(t, f.db, "UPDATE deployment_mode SET demo=true WHERE singleton")
	view, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if view.CanApprove {
		t.Fatal("demo mode exposed activation")
	}
	if _, err = f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, view.Snapshot, 1, 4)); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("demo activation request was not rejected", err)
	}
	tx, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, "SET LOCAL srez.inventory_activation = 'qa'")
	pvmCheck(t, err)
	if _, err := tx.ExecContext(ctx, `
 INSERT INTO inventory_balances (brand_id,product_id,color_id,variant_id,on_hand,held,allocated,version,activated_at)
 VALUES ($1,$2,$3,$4,1,0,0,1,now())`, f.brand, f.product, f.color, f.variant); err == nil {
		t.Fatal("demo activation bypassed the PostgreSQL gate")
	}
}
