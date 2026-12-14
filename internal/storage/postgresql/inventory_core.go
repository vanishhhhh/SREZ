package postgresql

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/usecase"
)

type inventoryCatalog struct {
	Product         int64 `db:"product_id"`
	Color           int64 `db:"color_id"`
	LegacyAvailable int64
}

func (t *managementTx) lockInventoryCatalog(ctx context.Context, variant int64) (inventoryCatalog, error) {
	var ids inventoryCatalog
	err := t.tx.GetContext(ctx, &ids, `
 SELECT p.id AS product_id,c.id AS color_id FROM product_variants v
 JOIN product_colors c ON c.id=v.product_color_id JOIN products p ON p.id=c.product_id
 WHERE v.id=$1 AND p.brand_id=$2`, variant, t.brandID)
	if err != nil {
		return ids, err
	}
	// The brand is already locked by WithinBrand. Match checkout's catalog order.
	var id int64
	if err = t.tx.GetContext(ctx, &id, "SELECT id FROM products WHERE id=$1 AND brand_id=$2 FOR UPDATE", ids.Product, t.brandID); err != nil {
		return ids, err
	}
	if err = t.tx.GetContext(ctx, &id, "SELECT id FROM product_colors WHERE id=$1 AND product_id=$2 FOR UPDATE", ids.Color, ids.Product); err != nil {
		return ids, err
	}
	err = t.tx.GetContext(ctx, &ids.LegacyAvailable, "SELECT stock FROM product_variants WHERE id=$1 AND product_color_id=$2 FOR UPDATE", variant, ids.Color)
	return ids, err
}

func (t *managementTx) lockInventoryOrderItem(ctx context.Context, cmd entities.InventoryCommand, product int64) (string, bool, error) {
	var orderID int64
	err := t.tx.GetContext(ctx, &orderID, `
 SELECT order_id FROM order_items WHERE id=$1 AND brand_id=$2 AND product_variant_id=$3 AND product_id=$4 AND quantity=$5`,
		cmd.OrderItemID, t.brandID, cmd.VariantID, product, cmd.Quantity)
	if err != nil {
		return "", false, err
	}
	var order struct {
		Status string `db:"status"`
		Demo   bool   `db:"demo"`
	}
	if err = t.tx.GetContext(ctx, &order, "SELECT status,(is_demo OR payment_sandbox) AS demo FROM orders WHERE id=$1 FOR UPDATE", orderID); err != nil {
		return "", false, err
	}
	var legacy bool
	err = t.tx.GetContext(ctx, &legacy, `
 SELECT EXISTS(SELECT 1 FROM order_reservations WHERE order_id=i.order_id AND product_variant_id=i.product_variant_id)
 FROM order_items i WHERE i.id=$1 AND i.order_id=$2 AND i.brand_id=$3 AND i.product_variant_id=$4 AND i.product_id=$5 AND i.quantity=$6
 FOR KEY SHARE OF i`, cmd.OrderItemID, orderID, t.brandID, cmd.VariantID, product, cmd.Quantity)
	return order.Status, order.Demo || legacy, err
}

func (t *managementTx) ApplyInventoryCommand(ctx context.Context, actor int64, cmd entities.InventoryCommand, active bool) (bool, error) {
	if cmd.BrandID != t.brandID {
		return false, usecase.ErrResourceHidden
	}
	if active && (actor <= 0 || (cmd.Action != entities.InventoryCorrect && cmd.Action != entities.InventoryReplenish)) {
		return false, usecase.ErrForbidden
	}
	var demo bool
	if err := t.tx.GetContext(ctx, &demo, "SELECT demo FROM deployment_mode WHERE singleton FOR SHARE"); err != nil {
		return false, err
	}
	if demo {
		return false, usecase.ErrInventoryConflict
	}
	ids, err := t.lockInventoryCatalog(ctx, cmd.VariantID)
	if err != nil {
		return false, inventoryMissing(err)
	}
	var orderStatus string
	if cmd.UsesObligation() {
		var excluded bool
		orderStatus, excluded, err = t.lockInventoryOrderItem(ctx, cmd, ids.Product)
		if err != nil {
			return false, inventoryMissing(err)
		}
		if excluded {
			return false, usecase.ErrInventoryConflict
		}
	}

	evidence, err := json.Marshal(struct {
		Command entities.InventoryCommand
		Actor   int64
	}{cmd, actor})
	if err != nil {
		return false, err
	}
	var replay bool
	err = t.tx.GetContext(ctx, &replay, `
 SELECT command=$2::jsonb FROM inventory_movements WHERE source_key=$1 AND command IS NOT NULL`, cmd.SourceKey, string(evidence))
	if err == nil {
		if replay {
			return false, nil
		}
		return false, usecase.ErrInventoryConflict
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if cmd.Action == entities.InventoryReserve && orderStatus != "unpaid" {
		return false, usecase.ErrInventoryConflict
	}

	var legacy bool
	if err = t.tx.GetContext(ctx, &legacy, `
 SELECT EXISTS(SELECT 1 FROM order_reservations r WHERE r.product_variant_id=$1 AND r.released_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM legacy_fulfillment_resolutions resolution
 WHERE resolution.order_id=r.order_id AND resolution.variant_id=r.product_variant_id AND r.consumed_at IS NOT NULL))`, cmd.VariantID); err != nil {
		return false, err
	}
	if legacy {
		return false, usecase.ErrInventoryConflict
	}

	var before entities.InventoryBalance
	err = t.tx.GetContext(ctx, &before, `
 SELECT on_hand,held,allocated,version FROM inventory_balances
 WHERE brand_id=$1 AND variant_id=$2 AND (activated_at IS NOT NULL)=$3 FOR UPDATE`, t.brandID, cmd.VariantID, active)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if (cmd.Action == entities.InventoryInitialize) != errors.Is(err, sql.ErrNoRows) {
		return false, usecase.ErrInventoryConflict
	}
	if before.Version != cmd.ExpectedVersion {
		return false, usecase.ErrInventoryConflict
	}

	var state string
	if cmd.UsesObligation() {
		err = t.tx.GetContext(ctx, &state, `
 SELECT state FROM inventory_obligations WHERE order_item_id=$1 AND brand_id=$2 AND variant_id=$3 FOR UPDATE`, cmd.OrderItemID, t.brandID, cmd.VariantID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
	}
	after, nextState, err := before.Transition(cmd, state)
	if err != nil {
		return false, err
	}
	if err = t.writeInventoryTransition(ctx, cmd, ids, before, after, state, nextState, active); err != nil {
		return false, err
	}
	if active {
		if err = projectInventoryStock(ctx, t.tx, cmd.VariantID, before, after); err != nil {
			return false, err
		}
	}
	err = t.appendInventoryMovement(ctx, cmd, ids, before, after, actor, evidence)
	return err == nil, err
}

func (t *managementTx) appendInventoryMovement(ctx context.Context, cmd entities.InventoryCommand, ids inventoryCatalog, before, after entities.InventoryBalance, actor int64, evidence []byte) error {
	_, err := t.tx.ExecContext(ctx, `
 INSERT INTO inventory_movements
 (brand_id,variant_id,kind,on_hand_delta,held_delta,allocated_delta,actor_user_id,reason_code,source_key,command,order_item_id,legacy_available)
 VALUES ($1,$2,$3,$4,$5,$6,NULLIF($7,0),$8,$9,$10,NULLIF($11,0),CASE WHEN $3='initial_count' THEN $12::bigint END)`, t.brandID, cmd.VariantID, cmd.Action,
		after.OnHand-before.OnHand, after.Held-before.Held, after.Allocated-before.Allocated, actor, cmd.Reason, cmd.SourceKey, string(evidence), cmd.OrderItemID, ids.LegacyAvailable)
	var duplicate *pq.Error
	if errors.As(err, &duplicate) && duplicate.Code == "23505" {
		return usecase.ErrInventoryConflict
	}
	return err
}

func (t *managementTx) writeInventoryTransition(ctx context.Context, cmd entities.InventoryCommand, ids inventoryCatalog, before, after entities.InventoryBalance, state, nextState string, active bool) error {
	if before.Version == 0 {
		_, err := t.tx.ExecContext(ctx, `
 INSERT INTO inventory_balances (brand_id,product_id,color_id,variant_id,on_hand,held,allocated,version)
 VALUES ($1,$2,$3,$4,$5,0,0,$6)`, t.brandID, ids.Product, ids.Color, cmd.VariantID, after.OnHand, after.Version)
		return err
	}
	if err := changedRow(t.tx.ExecContext(ctx, `
 UPDATE inventory_balances SET on_hand=$3,held=$4,allocated=$5,version=$6
 WHERE brand_id=$1 AND variant_id=$2 AND version=$7 AND (activated_at IS NOT NULL)=$8`,
		t.brandID, cmd.VariantID, after.OnHand, after.Held, after.Allocated, after.Version, before.Version, active)); err != nil {
		return err
	}
	if !cmd.UsesObligation() {
		return nil
	}
	if state == "" {
		_, err := t.tx.ExecContext(ctx, `
 INSERT INTO inventory_obligations (order_item_id,brand_id,variant_id,product_id,quantity,state)
 VALUES ($1,$2,$3,$4,$5,$6)`, cmd.OrderItemID, t.brandID, cmd.VariantID, ids.Product, cmd.Quantity, nextState)
		return err
	}
	return changedRow(t.tx.ExecContext(ctx, `
 UPDATE inventory_obligations SET state=$4 WHERE order_item_id=$1 AND brand_id=$2 AND variant_id=$3 AND state=$5`,
		cmd.OrderItemID, t.brandID, cmd.VariantID, nextState, state))
}

func inventoryMissing(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrResourceHidden
	}
	return err
}
