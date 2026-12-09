package postgresql_test

import (
	"context"
	"errors"
	"testing"

	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresFulfillmentOperatorShipmentAndRecipient(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := postgresql.SyntheticFulfillmentTestContext(t.Context())
	enableSyntheticInventory(t, f, f.variant)
	order, bo := checkoutFulfillment(t, f, f.variant)
	approveSyntheticPayment(t, f, order)
	start := fulfillmentCommand(f, bo, 0, 1, entities.FulfillmentApprove)
	if _, err := f.m.AttestShipmentTransition(t.Context(), f.owner, start); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("normal runtime accepted sandbox", err)
	}
	pvmCheck(t, applyShipmentCommand(t, f, bo, start, ctx))
	if _, err := f.m.ShipmentRecipient(ctx, f.owner, f.brand, bo, 0, ""); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("recipient accessible without grant", err)
	}
	key := "22000000-0000-4000-8000-000000000001"
	_, err := f.m.ShipmentRecipient(ctx, f.owner, f.brand, bo, 1, key)
	pvmCheck(t, err)
	_, err = f.m.ShipmentRecipient(ctx, f.owner, f.brand, bo, 1, key)
	pvmCheck(t, err)
	recipient, err := f.m.ShipmentRecipient(ctx, f.owner, f.brand, bo, 0, "")
	pvmCheck(t, err)
	if recipient.Name == "" || recipient.PostalCode == "" || count(t, f.db, "fulfillment_recipient_audit") != 2 {
		t.Fatal("missing recipient or audit")
	}
	if _, err = f.m.ShipmentRecipient(t.Context(), f.owner, f.brand, bo, 0, ""); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("sandbox recipient escaped test lane")
	}
	metadata := usecase.Shipment{Carrier: "postal", Tracking: "QA-TRACK-1"}
	key = "22000000-0000-4000-8000-000000000002"
	competingKey := "22000000-0000-4000-8000-000000000003"
	type writeResult struct {
		key     string
		applied bool
		err     error
	}
	startWrites := make(chan struct{})
	results := make(chan writeResult, 2)
	for _, attempt := range []string{key, competingKey} {
		go func() {
			<-startWrites
			applied, err := f.m.SaveShipment(ctx, f.owner, f.brand, bo, metadata, attempt)
			results <- writeResult{attempt, applied, err}
		}()
	}
	close(startWrites)
	winner, loser := <-results, <-results
	if !winner.applied {
		winner, loser = loser, winner
	}
	if !winner.applied || winner.err != nil || loser.applied || !errors.Is(loser.err, usecase.ErrConflict) ||
		count(t, f.db, "brand_shipments") != 1 || count(t, f.db, "shipment_metadata_events") != 1 {
		t.Fatalf("concurrent metadata writes: winner=%+v loser=%+v", winner, loser)
	}
	applied, err := f.m.SaveShipment(ctx, f.owner, f.brand, bo, metadata, winner.key)
	pvmCheck(t, err)
	if applied {
		t.Fatal("duplicate shipment write")
	}
	pick := fulfillmentCommand(f, bo, 1, 2, entities.FulfillmentPick)
	pvmCheck(t, applyShipmentCommand(t, f, bo, pick, ctx))
	if _, err = f.m.ShipmentRecipient(ctx, f.owner, f.brand, bo, 0, ""); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("old grant survived a transition", err)
	}
	pvmCheck(t, applyShipmentCommand(t, f, bo, fulfillmentCommand(f, bo, 2, 3, entities.FulfillmentPack), ctx))
	pvmCheck(t, applyShipmentCommand(t, f, bo, fulfillmentCommand(f, bo, 3, 4, entities.FulfillmentHandover), ctx))
	assertOrderInventory(t, f, f.variant, 0, 0, 0, 3, "consumed")
	exec(t, f.db, "UPDATE brands SET status='suspended' WHERE id=$1", f.brand)
	pvmCheck(t, applyShipmentCommand(t, f, bo, fulfillmentCommand(f, bo, 4, 5, entities.FulfillmentDeliver), ctx))
	view, err := f.m.ShipmentView(ctx, f.owner, f.brand, bo)
	pvmCheck(t, err)
	if view.State != entities.FulfillmentDelivered || view.Shipment == nil || len(view.Events) != 6 || view.Events[0].Provenance != "operator_attestation" {
		t.Fatal(view)
	}
	forged := entities.LegacyFulfillmentResolution{BrandID: f.brand, BrandOrderID: bo, VariantID: f.variant, Reason: "verified_other_resolution", Evidence: "22000000-0000-4000-8000-000000000004", SourceKey: "22000000-0000-4000-8000-000000000005"}
	if _, err = f.m.ResolveShipmentLegacy(ctx, f.owner, forged); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal("forged evidence", err)
	}
}

func applyShipmentCommand(t *testing.T, f pvmFixture, id int64, cmd entities.FulfillmentCommand, ctx context.Context) error {
	t.Helper()
	cmd.BrandOrderID = id
	cmd.Evidence = ""
	applied, err := f.m.AttestShipmentTransition(ctx, f.owner, cmd)
	if err == nil && !applied {
		t.Fatal("expected applied transition")
	}
	return err
}

func TestPostgresFulfillmentCancellationAfterAllocationAlreadyReleased(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := postgresql.SyntheticFulfillmentTestContext(t.Context())
	enableSyntheticInventory(t, f, f.variant)
	order, bo := checkoutFulfillment(t, f, f.variant)
	a := approveSyntheticPayment(t, f, order)
	pvmCheck(t, applyShipmentCommand(t, f, bo, fulfillmentCommand(f, bo, 0, 1, entities.FulfillmentApprove), ctx))
	exec(t, f.db, "UPDATE inventory_obligations SET state='released'")
	exec(t, f.db, "UPDATE inventory_balances SET allocated=0")
	exec(t, f.db, "UPDATE product_variants SET stock=1 WHERE id=$1", f.variant)
	repo := postgresql.NewPayments(f.db)
	r, err := repo.BeginRefund(ctx, order, "operator-released", 0)
	pvmCheck(t, err)
	pvmCheck(t, repo.ApplyRefund(ctx, r, payments.ProviderRefund{ID: "released-refund", PaymentID: a.ProviderID, Amount: r.Amount, Status: "succeeded"}))
	exec(t, f.db, "UPDATE brands SET status='suspended' WHERE id=$1", f.brand)
	pvmCheck(t, applyShipmentCommand(t, f, bo, fulfillmentCommand(f, bo, 1, 2, entities.FulfillmentCancel), ctx))
	assertOrderInventory(t, f, f.variant, 1, 0, 0, 2, "released")
}
