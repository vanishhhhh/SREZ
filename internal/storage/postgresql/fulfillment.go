package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"time"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/usecase"
)

type fulfillmentOrder struct {
	ID                int64      `db:"id"`
	Status            string     `db:"status"`
	Total             int64      `db:"total_kopecks"`
	PaidAt            *time.Time `db:"paid_at"`
	Demo              bool       `db:"is_demo"`
	Sandbox           bool       `db:"payment_sandbox"`
	Delivery          bool       `db:"delivery"`
	SyntheticDatabase bool       `db:"synthetic_database"`
}

// Only the test export can attach the private context key. No runtime
// configuration or transport can enable synthetic shipment decisions.
type syntheticFulfillmentKey struct{}

func (t *managementTx) lockFulfillmentOrder(ctx context.Context, brandOrderID int64) (fulfillmentOrder, error) {
	var order fulfillmentOrder
	var orderID int64
	if err := t.tx.GetContext(ctx, &orderID,
		"SELECT order_id FROM brand_orders WHERE id=$1 AND brand_id=$2", brandOrderID, t.brandID); err != nil {
		return order, inventoryMissing(err)
	}
	if err := lockOrderCatalogScope(ctx, t.tx, 0, orderID, t.brandID); err != nil {
		return order, err
	}
	if err := lockInventoryDeployment(ctx, t.tx); err != nil {
		return order, err
	}
	err := t.tx.GetContext(ctx, &order, `
 SELECT o.id,o.status,o.total_kopecks,o.paid_at,(o.is_demo OR mode.demo) AS is_demo,o.payment_sandbox,
 EXISTS(SELECT 1 FROM order_delivery_snapshots d WHERE d.order_id=o.id) AS delivery,
 current_database()='srez_payments_sandbox' AND NOT mode.demo AS synthetic_database
 FROM orders o CROSS JOIN deployment_mode mode WHERE o.id=$1 AND mode.singleton FOR UPDATE OF o`, orderID)
	return order, inventoryMissing(err)
}

func (t *managementTx) ApplyFulfillment(ctx context.Context, actor int64, cmd entities.FulfillmentCommand) (bool, error) {
	if cmd.BrandID != t.brandID {
		return false, usecase.ErrResourceHidden
	}
	order, err := t.lockFulfillmentOrder(ctx, cmd.BrandOrderID)
	if err != nil {
		return false, err
	}
	synthetic, _ := ctx.Value(syntheticFulfillmentKey{}).(bool)
	if synthetic {
		if !order.SyntheticDatabase || !order.Demo || !order.Sandbox {
			return false, usecase.ErrFulfillmentIneligible
		}
	} else if order.Demo || order.Sandbox || order.SyntheticDatabase {
		return false, usecase.ErrFulfillmentIneligible
	}

	var replay bool
	err = t.tx.GetContext(ctx, &replay, `
 SELECT brand_order_id=$2 AND actor_user_id=$3 AND action=$4 AND expected_version=$5 AND evidence=$6
 FROM brand_fulfillment_events WHERE source_key=$1`,
		cmd.SourceKey, cmd.BrandOrderID, actor, cmd.Action, cmd.ExpectedVersion, cmd.Evidence)
	if err == nil {
		if replay {
			return false, nil
		}
		return false, usecase.ErrConflict
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	row := entities.FulfillmentStatus{State: entities.FulfillmentAwaiting, Synthetic: synthetic}
	err = t.tx.GetContext(ctx, &row, "SELECT state,version,synthetic,returned FROM brand_fulfillments WHERE brand_order_id=$1 FOR UPDATE", cmd.BrandOrderID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if row.Synthetic != synthetic || row.Returned || row.Version != cmd.ExpectedVersion || row.Version == math.MaxInt64 {
		return false, usecase.ErrConflict
	}
	next, err := row.State.Transition(cmd.Action)
	if err != nil {
		return false, err
	}
	if err = t.applyFulfillmentDecision(ctx, actor, cmd, order, row); err != nil {
		return false, err
	}
	returned := row.Returned || cmd.Action == entities.FulfillmentReceiveReturn
	if row.Version == 0 {
		_, err = t.tx.ExecContext(ctx, `
 INSERT INTO brand_fulfillments(brand_order_id,state,version,synthetic,returned) VALUES($1,$2,1,$3,$4)`,
			cmd.BrandOrderID, next, synthetic, returned)
	} else {
		err = changedRow(t.tx.ExecContext(ctx, `
 UPDATE brand_fulfillments SET state=$2,version=version+1,returned=$3 WHERE brand_order_id=$1 AND version=$4`,
			cmd.BrandOrderID, next, returned, row.Version))
	}
	if err != nil {
		return false, err
	}
	_, err = t.tx.ExecContext(ctx, `
 INSERT INTO brand_fulfillment_events(source_key,brand_order_id,actor_user_id,action,expected_version,state,evidence)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, cmd.SourceKey, cmd.BrandOrderID, actor, cmd.Action, cmd.ExpectedVersion, next, cmd.Evidence)
	return err == nil, fulfillmentConflict(err)
}

func (t *managementTx) applyFulfillmentDecision(ctx context.Context, actor int64, cmd entities.FulfillmentCommand, order fulfillmentOrder, row entities.FulfillmentStatus) error {
	switch cmd.Action {
	case entities.FulfillmentDeliver, entities.FulfillmentReportException:
		// Record a physical fact after handover even if payment later changed.
		return nil
	case entities.FulfillmentReceiveReturn:
		return t.fulfillmentInventory(ctx, order.ID, actor, "consumed", entities.InventoryRestock, "physical_return_received", false)
	}

	finance, err := t.fulfillmentFinance(ctx, order, row.Synthetic)
	if err != nil {
		return err
	}
	if cmd.Action == entities.FulfillmentCancel {
		if finance != "refunded" && !((order.Status == "cancelled" || order.Status == "expired") && finance == "none") {
			return usecase.ErrFulfillmentIneligible
		}
		return t.fulfillmentInventory(ctx, order.ID, actor, "allocated", entities.InventoryReleaseAllocated, "fulfillment_cancelled", true)
	}
	if finance != "clear" || !order.Delivery {
		return usecase.ErrFulfillmentIneligible
	}
	if cmd.Action == entities.FulfillmentHandover {
		return t.fulfillmentInventory(ctx, order.ID, actor, "allocated", entities.InventoryConsume, "shipment_confirmed", false)
	}
	return t.fulfillmentInventory(ctx, order.ID, actor, "allocated", "", "", false)
}

// The parent order blocks new payment/refund requests. Lock existing attempts
// and refunds to serialize with worker result persistence. NO KEY UPDATE is
// compatible with the KEY SHARE taken by foreign keys in payment_operations.
func (t *managementTx) fulfillmentFinance(ctx context.Context, order fulfillmentOrder, synthetic bool) (string, error) {
	var attempts []struct {
		ID         string     `db:"id"`
		Status     string     `db:"status"`
		ProviderID *string    `db:"provider_id"`
		CapturedAt *time.Time `db:"provider_captured_at"`
		Amount     int64      `db:"amount_kopecks"`
		Test       bool       `db:"test"`
	}
	if err := t.tx.SelectContext(ctx, &attempts, `
 SELECT id,status,provider_id,provider_captured_at,amount_kopecks,test
 FROM payment_attempts WHERE order_id=$1 AND status<>'canceled' ORDER BY id FOR NO KEY UPDATE`, order.ID); err != nil {
		return "", err
	}
	if len(attempts) == 0 {
		return "none", nil
	}
	p := attempts[0]
	if len(attempts) != 1 || order.Status != "paid" || p.Status != "succeeded" || p.ProviderID == nil || *p.ProviderID == "" ||
		p.Test != synthetic || p.Amount != order.Total || order.PaidAt == nil || p.CapturedAt == nil || !p.CapturedAt.Equal(*order.PaidAt) {
		return "unresolved", nil
	}
	var refunds []struct {
		Status     string  `db:"status"`
		ProviderID *string `db:"provider_id"`
		Amount     int64   `db:"amount_kopecks"`
	}
	if err := t.tx.SelectContext(ctx, &refunds, `
 SELECT status,provider_id,amount_kopecks FROM payment_refunds WHERE payment_id=$1 ORDER BY id FOR NO KEY UPDATE`, p.ID); err != nil {
		return "", err
	}
	if len(refunds) == 0 {
		return "clear", nil
	}
	remaining := p.Amount
	for _, refund := range refunds {
		if refund.Status != "succeeded" || refund.ProviderID == nil || *refund.ProviderID == "" || refund.Amount > remaining {
			return "unresolved", nil
		}
		remaining -= refund.Amount
	}
	if remaining == 0 {
		return "refunded", nil
	}
	// A partial refund has no verified brand/item allocation.
	return "unresolved", nil
}

func (t *managementTx) fulfillmentInventory(ctx context.Context, orderID, actor int64, expected string, action entities.InventoryAction, reason string, allowNone bool) error {
	var items []orderInventoryItem
	if err := t.tx.SelectContext(ctx, &items, `
 SELECT i.id,i.brand_id,i.product_id,i.product_variant_id,i.quantity,COALESCE(o.state,'') AS state
 FROM order_items i LEFT JOIN inventory_obligations o ON o.order_item_id=i.id
 WHERE i.order_id=$1 AND i.brand_id=$2 ORDER BY i.product_variant_id,i.id`, orderID, t.brandID); err != nil {
		return err
	}
	if len(items) == 0 {
		return usecase.ErrFulfillmentIneligible
	}
	if allowNone {
		var unresolved bool
		if err := t.tx.GetContext(ctx, &unresolved, `
 SELECT EXISTS(SELECT 1 FROM order_reservations r
 JOIN order_items i ON i.order_id=r.order_id AND i.product_variant_id=r.product_variant_id
 WHERE r.order_id=$1 AND i.brand_id=$2 AND r.released_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM inventory_obligations o WHERE o.order_item_id=i.id)
 AND NOT EXISTS (SELECT 1 FROM legacy_fulfillment_resolutions resolution
     WHERE resolution.order_id=r.order_id AND resolution.variant_id=r.product_variant_id
       AND r.consumed_at IS NOT NULL))`, orderID, t.brandID); err != nil {
			return err
		}
		if unresolved {
			return usecase.ErrFulfillmentIneligible
		}
	}
	for _, item := range items {
		if allowNone && (item.State == "" || item.State == "released") {
			continue
		}
		if item.State != expected {
			return usecase.ErrFulfillmentIneligible
		}
		if action != "" {
			if _, err := applyOrderInventoryMovement(ctx, t.tx, item, action, reason, actor); err != nil {
				return err
			}
		}
	}
	return nil
}

func (t *managementTx) ResolveLegacyFulfillment(ctx context.Context, actor int64, cmd entities.LegacyFulfillmentResolution) (bool, error) {
	if cmd.BrandID != t.brandID {
		return false, usecase.ErrResourceHidden
	}
	order, err := t.lockFulfillmentOrder(ctx, cmd.BrandOrderID)
	if err != nil {
		return false, err
	}
	// Historical evidence can settle a physical obligation but never turns a
	// sandbox handover into a real-world shipment.
	if (order.Demo || order.Sandbox) && cmd.Reason != "verified_other_resolution" {
		return false, usecase.ErrFulfillmentIneligible
	}
	var replay bool
	err = t.tx.GetContext(ctx, &replay, `
 SELECT order_id=$2 AND variant_id=$3 AND brand_id=$4 AND actor_user_id=$5 AND reason=$6 AND evidence=$7
 FROM legacy_fulfillment_resolutions WHERE source_key=$1`,
		cmd.SourceKey, order.ID, cmd.VariantID, t.brandID, actor, cmd.Reason, cmd.Evidence)
	if err == nil {
		if replay {
			return false, nil
		}
		return false, usecase.ErrConflict
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	result, err := t.tx.ExecContext(ctx, `
 INSERT INTO legacy_fulfillment_resolutions(order_id,variant_id,brand_id,source_key,actor_user_id,reason,evidence)
 SELECT r.order_id,r.product_variant_id,i.brand_id,$4,$5,$6,$7
 FROM order_reservations r JOIN order_items i ON i.order_id=r.order_id AND i.product_variant_id=r.product_variant_id
 WHERE r.order_id=$1 AND r.product_variant_id=$2 AND i.brand_id=$3
 AND r.quantity=i.quantity AND r.consumed_at IS NOT NULL AND r.released_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM inventory_obligations o WHERE o.order_item_id=i.id)`,
		order.ID, cmd.VariantID, t.brandID, cmd.SourceKey, actor, cmd.Reason, cmd.Evidence)
	if err != nil {
		return false, fulfillmentConflict(err)
	}
	rows, err := result.RowsAffected()
	if err == nil && rows != 1 {
		return false, usecase.ErrFulfillmentIneligible
	}
	return err == nil, err
}

func fulfillmentConflict(err error) error {
	var pg *pq.Error
	if errors.As(err, &pg) && pg.Code == "23505" {
		return usecase.ErrConflict
	}
	return err
}

func (t *managementTx) BrandFulfillment(ctx context.Context, id int64) (view entities.FulfillmentStatus, err error) {
	err = t.tx.GetContext(ctx, &view, `
 SELECT COALESCE(f.state,'awaiting') AS state, COALESCE(f.version,0) AS version,
        COALESCE(f.synthetic,false) AS synthetic, COALESCE(f.returned,false) AS returned
 FROM brand_orders bo LEFT JOIN brand_fulfillments f ON f.brand_order_id=bo.id
 WHERE bo.id=$1 AND bo.brand_id=$2`, id, t.brandID)
	return view, inventoryMissing(err)
}
