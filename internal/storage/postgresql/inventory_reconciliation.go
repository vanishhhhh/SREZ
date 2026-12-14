package postgresql

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"

	"srez/internal/entities"
	"srez/internal/usecase"
)

func (t *managementTx) InventoryActivationAllowed(ctx context.Context) (bool, error) {
	var allowed bool
	err := t.tx.GetContext(ctx, &allowed, "SELECT inventory_qa_activation_allowed()")
	return allowed, err
}

func (t *managementTx) InventoryReconciliation(ctx context.Context, variant int64) (view usecase.InventoryReconciliation, err error) {
	var row struct {
		usecase.InventoryReconciliation
		Revision string `db:"revision"`
	}
	err = t.tx.GetContext(ctx, &row, `
 SELECT v.stock AS legacy_available,v.xmin::text AS revision,
        b.activated_at IS NOT NULL AS active,
        (b.variant_id IS NOT NULL AND b.activated_at IS NULL) AS staged,
        legacy.held AS legacy_held, legacy.committed AS legacy_committed,
        opening.delta AS opening_delta
 FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id
 JOIN products p ON p.id=c.product_id AND p.brand_id=$1
 LEFT JOIN inventory_balances b ON b.variant_id=v.id AND b.brand_id=p.brand_id
 CROSS JOIN LATERAL (
     SELECT COALESCE(SUM(quantity) FILTER (WHERE consumed_at IS NULL),0)::bigint AS held,
            COALESCE(SUM(quantity) FILTER (WHERE consumed_at IS NOT NULL),0)::bigint AS committed
     FROM order_reservations r WHERE r.product_variant_id=v.id AND r.released_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM legacy_fulfillment_resolutions resolution
           WHERE resolution.order_id=r.order_id AND resolution.variant_id=r.product_variant_id AND r.consumed_at IS NOT NULL)
 ) legacy
 LEFT JOIN LATERAL (
     SELECT on_hand_delta-legacy_available AS delta FROM inventory_movements
     WHERE brand_id=p.brand_id AND variant_id=v.id AND kind='initial_count'
       AND legacy_available IS NOT NULL ORDER BY id LIMIT 1
 ) opening ON b.activated_at IS NOT NULL
 WHERE v.id=$2`, t.brandID, variant)
	if err != nil {
		return view, inventoryMissing(err)
	}
	view = row.InventoryReconciliation
	data, err := json.Marshal(struct {
		Brand, Variant int64
		Revision       string
		View           usecase.InventoryReconciliation
	}{t.brandID, variant, row.Revision, view})
	if err != nil {
		return view, err
	}
	hash := sha256.Sum256(data)
	view.Snapshot = hex.EncodeToString(hash[:])
	return view, nil
}

func (t *managementTx) ApproveInventory(ctx context.Context, actor int64, approval usecase.InventoryApproval) (bool, error) {
	cmd := approval.Command
	if cmd.BrandID != t.brandID {
		return false, usecase.ErrResourceHidden
	}
	if err := lockInventoryDeployment(ctx, t.tx); err != nil {
		return false, err
	}
	allowed, err := t.InventoryActivationAllowed(ctx)
	if err != nil {
		return false, err
	}
	if !allowed {
		return false, usecase.ErrForbidden
	}
	ids, err := t.lockInventoryCatalog(ctx, cmd.VariantID)
	if err != nil {
		return false, inventoryMissing(err)
	}
	evidence, err := json.Marshal(struct {
		Approval usecase.InventoryApproval
		Actor    int64
	}{approval, actor})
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
	view, err := t.InventoryReconciliation(ctx, cmd.VariantID)
	if err != nil {
		return false, err
	}
	if view.Snapshot != approval.Snapshot {
		return false, usecase.ErrInventoryReviewChanged
	}
	if view.LegacyHeld != 0 || view.LegacyCommitted != 0 || view.Staged {
		return false, usecase.ErrInventoryDrainRequired
	}
	if view.Active {
		return false, usecase.ErrInventoryConflict
	}
	before := entities.InventoryBalance{}
	after, _, err := before.Transition(cmd, "")
	if err != nil {
		return false, err
	}
	if err = t.writeInventoryTransition(ctx, cmd, ids, before, after, "", "", false); err != nil {
		return false, err
	}
	if err = t.appendInventoryMovement(ctx, cmd, ids, before, after, actor, evidence); err != nil {
		return false, err
	}
	if err = changedRow(t.tx.ExecContext(ctx, "UPDATE product_variants SET stock=$2 WHERE id=$1 AND stock=$3", cmd.VariantID, after.OnHand, ids.LegacyAvailable)); err != nil {
		return false, err
	}
	if _, err = t.tx.ExecContext(ctx, "SET LOCAL srez.inventory_activation = 'qa'"); err != nil {
		return false, err
	}
	err = changedRow(t.tx.ExecContext(ctx, `
 UPDATE inventory_balances SET activated_at=clock_timestamp()
 WHERE brand_id=$1 AND variant_id=$2 AND activated_at IS NULL`, t.brandID, cmd.VariantID))
	return err == nil, err
}
