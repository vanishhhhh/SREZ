package postgresql_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/lib/pq"

	"srez/internal/devseed"
	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

type fulfillmentProvider struct{ payments.PaymentProvider }

func (fulfillmentProvider) Create(_ context.Context, a payments.Attempt) (payments.ProviderPayment, error) {
	return payments.ProviderPayment{
		ID: "synthetic-verified-capture", AttemptID: a.ID, OrderID: fmt.Sprint(a.OrderID), ShopID: "123",
		Test: true, Amount: a.Amount, Status: "succeeded", CapturedAt: a.Created,
	}, nil
}

func checkoutFulfillment(t *testing.T, f pvmFixture, variants ...int64) (int64, int64) {
	t.Helper()
	ctx := t.Context()
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	for _, v := range variants {
		_, err := shopping.ChangeCart(ctx, f.owner, v, 1, true)
		pvmCheck(t, err)
	}
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	order, err := orders.CheckoutWithDelivery(ctx, f.owner, &entities.Delivery{
		City: "Тестовый город", NoStreet: true, House: "1", PostalCode: "123456",
		Recipient: "Тестовый получатель", Phone: "+70000000000",
	})
	pvmCheck(t, err)
	var brandOrderID int64
	pvmCheck(t, f.db.Get(&brandOrderID, "SELECT id FROM brand_orders WHERE order_id=$1 AND brand_id=$2", order.ID(), f.brand))
	return order.ID(), brandOrderID
}

func approveSyntheticPayment(t *testing.T, f pvmFixture, orderID int64) payments.Attempt {
	t.Helper()
	ctx := t.Context()
	repo := postgresql.NewPayments(f.db)
	service := payments.New(repo, fulfillmentProvider{}, "return", "123")
	_, err := service.Begin(ctx, f.owner, orderID)
	pvmCheck(t, err)
	attempt, err := repo.Current(ctx, f.owner, orderID)
	pvmCheck(t, err)
	if attempt.Status != "succeeded" {
		t.Fatal(attempt.Status)
	}
	return attempt
}

func fulfillmentCommand(f pvmFixture, bo, version, seq int64, action entities.FulfillmentAction) entities.FulfillmentCommand {
	cmd := entities.FulfillmentCommand{
		BrandID: f.brand, BrandOrderID: bo, ExpectedVersion: version, Action: action,
		SourceKey: fmt.Sprintf("20000000-0000-4000-8000-%012x", seq),
	}
	if action != entities.FulfillmentApprove && action != entities.FulfillmentPick && action != entities.FulfillmentPack {
		cmd.Evidence = "synthetic-record-1"
	}
	return cmd
}

func applyFulfillment(t *testing.T, ctx context.Context, f pvmFixture, actor int64, cmd entities.FulfillmentCommand) {
	t.Helper()
	applied, err := f.m.FulfillBrandOrder(ctx, actor, cmd)
	if err != nil || !applied {
		t.Fatalf("%s applied=%t err=%v", cmd.Action, applied, err)
	}
}

func packSynthetic(t *testing.T, ctx context.Context, f pvmFixture, bo int64) {
	t.Helper()
	for index, action := range []entities.FulfillmentAction{entities.FulfillmentApprove, entities.FulfillmentPick, entities.FulfillmentPack} {
		applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, int64(index), int64(index+1), action))
	}
}

func TestPostgresFulfillmentLifecycleAndTenantBoundaries(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := postgresql.SyntheticFulfillmentTestContext(t.Context())
	pvmCheck(t, devseed.Apply(ctx, f.db))
	var other, stock int64
	pvmCheck(t, f.db.QueryRow(`SELECT v.id,v.stock FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id
 JOIN products p ON p.id=c.product_id WHERE p.brand_id<>$1 AND v.stock>0 ORDER BY v.id LIMIT 1`, f.brand).Scan(&other, &stock))
	for _, v := range []int64{f.variant, other} {
		enableSyntheticInventory(t, f, v)
	}
	order, bo := checkoutFulfillment(t, f, f.variant, other)
	start := fulfillmentCommand(f, bo, 0, 1, entities.FulfillmentApprove)
	if _, err := f.m.FulfillBrandOrder(ctx, f.owner, start); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("unpaid order was eligible", err)
	}
	approveSyntheticPayment(t, f, order)
	if _, err := f.m.FulfillBrandOrder(t.Context(), f.owner, start); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("sandbox order could enter real fulfillment", err)
	}

	editor := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "fulfillment_editor")
	support := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "fulfillment_support")
	for _, member := range []struct {
		id          int64
		name, grant string
	}{
		{editor, "fulfillment_editor", "editor"}, {support, "fulfillment_support", "support"},
	} {
		_, err := f.m.Invite(ctx, f.owner, f.brand, member.name, member.grant)
		pvmCheck(t, err)
		_, err = f.m.Invitation(ctx, member.id, f.brand, true)
		pvmCheck(t, err)
	}
	if _, err := f.m.FulfillBrandOrder(ctx, editor, start); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("editor could fulfill", err)
	}
	var foreignBO int64
	pvmCheck(t, f.db.Get(&foreignBO, "SELECT id FROM brand_orders WHERE order_id=$1 AND brand_id<>$2", order, f.brand))
	foreign := start
	foreign.BrandOrderID = foreignBO
	if _, err := f.m.FulfillBrandOrder(ctx, f.owner, foreign); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("cross-brand shipment was accessible", err)
	}
	applyFulfillment(t, ctx, f, support, start)
	applyFulfillment(t, ctx, f, support, fulfillmentCommand(f, bo, 1, 2, entities.FulfillmentPick))
	pvmCheck(t, f.m.Revoke(ctx, f.owner, f.brand, support))
	if _, err := f.m.FulfillBrandOrder(ctx, support, fulfillmentCommand(f, bo, 1, 2, entities.FulfillmentPick)); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("revoked replay was authorized", err)
	}
	applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 2, 3, entities.FulfillmentPack))
	handover := fulfillmentCommand(f, bo, 3, 4, entities.FulfillmentHandover)
	exec(t, f.db, "ALTER TABLE brand_fulfillment_events ADD CONSTRAINT qa_event_reject CHECK(action <> 'handover')")
	if _, err := f.m.FulfillBrandOrder(ctx, f.owner, handover); err == nil {
		t.Fatal("expected journal failure")
	}
	assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
	exec(t, f.db, "ALTER TABLE brand_fulfillment_events DROP CONSTRAINT qa_event_reject")
	starts := make(chan struct{})
	type handoverResult struct {
		applied bool
		err     error
	}
	results := make(chan handoverResult, 2)
	for range 2 {
		go func() {
			<-starts
			applied, err := f.m.FulfillBrandOrder(ctx, f.owner, handover)
			results <- handoverResult{applied, err}
		}()
	}
	close(starts)
	first, second := <-results, <-results
	pvmCheck(t, first.err)
	pvmCheck(t, second.err)
	if first.applied == second.applied {
		t.Fatal("concurrent handovers did not produce one commit and one replay")
	}
	changed := handover
	changed.Evidence = "different-record"
	if _, err := f.m.FulfillBrandOrder(ctx, f.owner, changed); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal("conflicting replay accepted", err)
	}
	assertOrderInventory(t, f, f.variant, 0, 0, 0, 3, "consumed")
	assertOrderInventory(t, f, other, int(stock), 0, 1, 2, "allocated")
	applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 4, 5, entities.FulfillmentReportException))
	applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 5, 6, entities.FulfillmentDeliver))
	applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 6, 7, entities.FulfillmentReceiveReturn))
	if _, err := f.m.FulfillBrandOrder(ctx, f.owner, fulfillmentCommand(f, bo, 7, 8, entities.FulfillmentReceiveReturn)); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal("duplicate return receipt accepted", err)
	}
	assertOrderInventory(t, f, f.variant, 1, 0, 0, 4, "consumed")
	status, err := f.m.BrandFulfillment(ctx, f.owner, f.brand, bo)
	pvmCheck(t, err)
	if status.State != entities.FulfillmentDelivered || !status.Returned || !status.Synthetic || status.Version != 7 ||
		count(t, f.db, "brand_fulfillment_events") != 7 {
		t.Fatal("invalid fulfillment history", status)
	}
}

func TestPostgresFulfillmentRefundVsHandover(t *testing.T) {
	for _, shipmentFirst := range []bool{false, true} {
		t.Run(fmt.Sprint(shipmentFirst), func(t *testing.T) {
			f := inventorySandboxFixture(t)
			ctx, cancel := context.WithTimeout(postgresql.SyntheticFulfillmentTestContext(t.Context()), 5*time.Second)
			defer cancel()
			enableSyntheticInventory(t, f, f.variant)
			order, bo := checkoutFulfillment(t, f, f.variant)
			attempt := approveSyntheticPayment(t, f, order)
			packSynthetic(t, ctx, f, bo)
			repo := postgresql.NewPayments(f.db)
			handover := fulfillmentCommand(f, bo, 3, 4, entities.FulfillmentHandover)
			barrier, err := f.db.BeginTxx(ctx, nil)
			pvmCheck(t, err)
			defer barrier.Rollback()
			var id int64
			var statement = "SELECT id FROM brands WHERE id=$1 FOR UPDATE"
			target := f.brand
			if shipmentFirst {
				statement = "SELECT brand_order_id FROM brand_fulfillments WHERE brand_order_id=$1 FOR UPDATE"
				target = bo
			}
			pvmCheck(t, barrier.GetContext(ctx, &id, statement, target))
			shipped, refunded := make(chan error, 1), make(chan error, 1)
			go func() { _, err := f.m.FulfillBrandOrder(ctx, f.owner, handover); shipped <- err }()
			if shipmentFirst {
				for {
					probe, err := f.db.BeginTxx(ctx, nil)
					pvmCheck(t, err)
					err = probe.GetContext(ctx, &id, "SELECT id FROM orders WHERE id=$1 FOR UPDATE NOWAIT", order)
					_ = probe.Rollback()
					var pg *pq.Error
					if errors.As(err, &pg) && pg.Code == "55P03" {
						break
					}
					pvmCheck(t, err)
					time.Sleep(5 * time.Millisecond)
				}
			}
			go func() {
				refund, err := repo.BeginRefund(ctx, order, "operator-fulfillment-full", 0)
				if err == nil {
					err = repo.ApplyRefund(ctx, refund, payments.ProviderRefund{ID: "confirmed-refund", PaymentID: attempt.ProviderID, Amount: refund.Amount, Status: "succeeded"})
				}
				refunded <- err
			}()
			if !shipmentFirst {
				pvmCheck(t, <-refunded)
			}
			pvmCheck(t, barrier.Commit())
			err = <-shipped
			if shipmentFirst {
				pvmCheck(t, err)
				pvmCheck(t, <-refunded)
				assertOrderInventory(t, f, f.variant, 0, 0, 0, 3, "consumed")
				if _, err := f.m.FulfillBrandOrder(ctx, f.owner, fulfillmentCommand(f, bo, 4, 5, entities.FulfillmentCancel)); !errors.Is(err, entities.ErrInvalidTransition) {
					t.Fatal("refund enabled cancellation after handover", err)
				}
			} else {
				if !errors.Is(err, usecase.ErrFulfillmentIneligible) {
					t.Fatal("refund did not block handover", err)
				}
				assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
				applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 3, 5, entities.FulfillmentCancel))
				assertOrderInventory(t, f, f.variant, 1, 0, 0, 3, "released")
			}
		})
	}
}

func TestPostgresFulfillmentLegacyResolutionUnlocksReconciliation(t *testing.T) {
	f := inventoryApprovalFixture(t)
	f.m.EnableInventoryQA()
	ctx := t.Context()
	order, bo := checkoutFulfillment(t, f, f.variant)
	cmd := entities.LegacyFulfillmentResolution{
		BrandID: f.brand, BrandOrderID: bo, VariantID: f.variant,
		SourceKey: "22000000-0000-4000-8000-000000000001",
		Reason:    "verified_other_resolution", Evidence: "25000000-0000-4000-8000-000000000001",
	}
	exec(t, f.db, `INSERT INTO fulfillment_operator_evidence(id,brand_order_id,actor_user_id,action,provenance,variant_id,record_digest)
 VALUES ($1,$2,$3,$4,'verified_disposition',$5,$6)`, cmd.Evidence, bo, f.owner, cmd.Reason, f.variant, strings.Repeat("a", 64))
	if _, err := f.m.ResolveShipmentLegacy(ctx, f.owner, cmd); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("an unconsumed reservation was resolved", err)
	}
	approveSyntheticPayment(t, f, order)
	before, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if before.CanApprove || before.LegacyCommitted != 1 {
		t.Fatal(before)
	}
	if _, err := f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, before.Snapshot, 1, 1)); !errors.Is(err, usecase.ErrInventoryDrainRequired) {
		t.Fatal("unverified commitment did not block activation", err)
	}
	handover := cmd
	handover.Reason = "verified_handover"
	handover.Evidence = "25000000-0000-4000-8000-000000000002"
	exec(t, f.db, `INSERT INTO fulfillment_operator_evidence(id,brand_order_id,actor_user_id,action,provenance,variant_id,record_digest)
 VALUES ($1,$2,$3,$4,'verified_disposition',$5,$6)`, handover.Evidence, bo, f.owner, handover.Reason, f.variant, strings.Repeat("a", 64))
	if _, err := f.m.ResolveShipmentLegacy(ctx, f.owner, handover); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("sandbox order recorded a real handover", err)
	}
	unknown := cmd
	unknown.Evidence = "25000000-0000-4000-8000-000000000003"
	if _, err := f.m.ResolveShipmentLegacy(ctx, f.owner, unknown); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("unknown evidence cleared a legacy obligation", err)
	}

	query, err := os.ReadFile("../../../scripts/record-fulfillment-evidence.sql")
	pvmCheck(t, err)
	cmd.Evidence = "25000000-0000-4000-8000-000000000004"
	var audit struct {
		ID         string    `db:"id"`
		RecordedBy string    `db:"recorded_by"`
		RecordedAt time.Time `db:"recorded_at"`
	}
	pvmCheck(t, f.db.Get(&audit, string(query), cmd.Evidence, bo, f.owner, f.variant, cmd.Reason, strings.Repeat("b", 64)))
	if audit.ID != cmd.Evidence || audit.RecordedBy == "" || audit.RecordedAt.IsZero() {
		t.Fatal("evidence intake failed to preserve verifier provenance")
	}
	applied, err := f.m.ResolveShipmentLegacy(ctx, f.owner, cmd)
	pvmCheck(t, err)
	if !applied {
		t.Fatal("confirmed resolution not recorded")
	}
	applied, err = f.m.ResolveShipmentLegacy(ctx, f.owner, cmd)
	pvmCheck(t, err)
	if applied || count(t, f.db, "legacy_fulfillment_resolutions") != 1 || count(t, f.db, "inventory_obligations") != 0 {
		t.Fatal("historical fulfillment replay or artificial allocation")
	}
	view, err := f.m.ShipmentView(ctx, f.owner, f.brand, bo)
	pvmCheck(t, err)
	if len(view.Events) != 1 || view.Events[0].Provenance != "verified_disposition" {
		t.Fatal("missing verified resolution history")
	}
	auditStock(t, f, 0)
	var consumed bool
	pvmCheck(t, f.db.Get(&consumed, "SELECT consumed_at IS NOT NULL AND released_at IS NULL FROM order_reservations WHERE order_id=$1", order))
	if !consumed {
		t.Fatal("original reservation was rewritten")
	}
	fresh, err := f.m.InventoryReconciliation(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if !fresh.CanApprove || fresh.LegacyCommitted != 0 || fresh.Snapshot == before.Snapshot {
		t.Fatal(fresh)
	}
	_, err = f.m.ApproveInventory(ctx, f.owner, inventoryApproval(f, fresh.Snapshot, 2, 1))
	pvmCheck(t, err)
	assertOrderInventory(t, f, f.variant, 1, 0, 0, 1, "")
}

func TestPostgresFulfillmentRefusesUncertainFinancialEvidence(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := postgresql.SyntheticFulfillmentTestContext(t.Context())
	enableSyntheticInventory(t, f, f.variant)
	order, bo := checkoutFulfillment(t, f, f.variant)
	a := approveSyntheticPayment(t, f, order)
	start := fulfillmentCommand(f, bo, 0, 1, entities.FulfillmentApprove)
	exec(t, f.db, "UPDATE payment_attempts SET provider_captured_at=NULL WHERE id=$1", a.ID)
	if _, err := f.m.FulfillBrandOrder(ctx, f.owner, start); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("paid lifecycle bypassed missing capture evidence", err)
	}
	exec(t, f.db, "UPDATE payment_attempts SET provider_captured_at=(SELECT paid_at FROM orders WHERE id=$2) WHERE id=$1", a.ID, order)
	repo := postgresql.NewPayments(f.db)
	refund, err := repo.BeginRefund(ctx, order, "operator-partial-fulfillment", 1)
	pvmCheck(t, err)
	if _, err = f.m.FulfillBrandOrder(ctx, f.owner, start); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("pending refund did not prevent fulfillment", err)
	}
	pvmCheck(t, repo.ApplyRefund(ctx, refund, payments.ProviderRefund{ID: "partial-verified", PaymentID: a.ProviderID, Amount: 1, Status: "succeeded"}))
	if _, err = f.m.FulfillBrandOrder(ctx, f.owner, start); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("partial refund implicitly assigned to a brand", err)
	}
	assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
}
