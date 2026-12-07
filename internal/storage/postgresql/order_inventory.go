package postgresql

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jmoiron/sqlx"

	"srez/internal/entities"
	"srez/internal/usecase"
)

// Stabilize the execution lane before creating or locking the parent order.
func lockInventoryDeployment(ctx context.Context, tx *sqlx.Tx) error {
	var demo bool
	return tx.GetContext(ctx, &demo, "SELECT demo FROM deployment_mode WHERE singleton FOR SHARE")
}

type orderInventoryItem struct {
	ID        int64  `db:"id"`
	BrandID   int64  `db:"brand_id"`
	ProductID int64  `db:"product_id"`
	VariantID int64  `db:"product_variant_id"`
	Quantity  int64  `db:"quantity"`
	State     string `db:"state"`
}

// Checkout and existing-order callers hold the catalog locks before entering
// this helper. The parent order also serializes all mutations of its holds.
func applyOrderInventory(ctx context.Context, tx *sqlx.Tx, item orderInventoryItem, action entities.InventoryAction, reason string) (bool, error) {
	return applyOrderInventoryMovement(ctx, tx, item, action, reason, 0)
}

func applyOrderInventoryMovement(ctx context.Context, tx *sqlx.Tx, item orderInventoryItem, action entities.InventoryAction, reason string, actor int64) (bool, error) {
	var before entities.InventoryBalance
	err := tx.GetContext(ctx, &before, `
 SELECT on_hand,held,allocated,version FROM inventory_balances
 WHERE brand_id=$1 AND variant_id=$2 AND product_id=$3 AND activated_at IS NOT NULL FOR UPDATE`,
		item.BrandID, item.VariantID, item.ProductID)
	if errors.Is(err, sql.ErrNoRows) && action == entities.InventoryReserve {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// The UUID is stable for the originating order item and transition. Version
	// comes from the locked balance, not a buyer or worker observation.
	key := sha256.Sum256([]byte(fmt.Sprintf("srez-order-inventory/v1/%d/%s", item.ID, action)))
	key[6] = (key[6] & 0x0f) | 0x80
	key[8] = (key[8] & 0x3f) | 0x80
	cmd := entities.InventoryCommand{
		BrandID: item.BrandID, VariantID: item.VariantID, OrderItemID: item.ID,
		Quantity: item.Quantity, ExpectedVersion: before.Version, Action: action, Reason: reason,
		SourceKey: fmt.Sprintf("%x-%x-%x-%x-%x", key[:4], key[4:6], key[6:8], key[8:10], key[10:16]),
	}
	if action == entities.InventoryRestock {
		cmd.OrderItemID = 0
	}
	if action == entities.InventoryReserve {
		var allowed bool
		err = tx.GetContext(ctx, &allowed, `
 SELECT NOT mode.demo AND CASE WHEN current_database()='srez_payments_sandbox'
        THEN o.is_demo AND o.payment_sandbox ELSE NOT(o.is_demo OR o.payment_sandbox) END
 FROM order_items i JOIN orders o ON o.id=i.order_id CROSS JOIN deployment_mode mode
 WHERE i.id=$1 AND mode.singleton`, item.ID)
		if err != nil {
			return false, err
		}
		if !allowed {
			return false, usecase.ErrInventoryConflict
		}
		if item.Quantity > before.OnHand-before.Held-before.Allocated {
			return false, usecase.ErrInsufficientStock
		}
	}
	after, next, err := before.Transition(cmd, item.State)
	if err != nil {
		return false, err
	}
	adapter := managementTx{tx: tx, brandID: item.BrandID}
	ids := inventoryCatalog{Product: item.ProductID}
	if err = adapter.writeInventoryTransition(ctx, cmd, ids, before, after, item.State, next, true); err != nil {
		return false, err
	}
	// Fail closed if legacy stock already diverged from the locked ledger.
	if err = projectInventoryStock(ctx, tx, item.VariantID, before, after); err != nil {
		return false, err
	}
	evidence, err := json.Marshal(cmd)
	if err != nil {
		return false, err
	}
	if err = adapter.appendInventoryMovement(ctx, cmd, ids, before, after, actor, evidence); err != nil {
		return false, err
	}
	return true, nil
}

func transitionOrderInventory(ctx context.Context, tx *sqlx.Tx, orderID int64, action entities.InventoryAction, reason string) error {
	var items []orderInventoryItem
	if err := tx.SelectContext(ctx, &items, `
 SELECT obligation.order_item_id AS id, obligation.brand_id, obligation.product_id,
        obligation.variant_id AS product_variant_id, obligation.quantity, obligation.state
 FROM inventory_obligations obligation JOIN order_items item ON item.id=obligation.order_item_id
 WHERE item.order_id=$1 AND obligation.state='held' ORDER BY obligation.variant_id, obligation.order_item_id`, orderID); err != nil {
		return err
	}
	for _, item := range items {
		if _, err := applyOrderInventory(ctx, tx, item, action, reason); err != nil {
			return err
		}
	}
	return nil
}

func projectInventoryStock(ctx context.Context, tx *sqlx.Tx, variantID int64, before, after entities.InventoryBalance) error {
	result, err := tx.ExecContext(ctx, "UPDATE product_variants SET stock=$2 WHERE id=$1 AND stock=$3",
		variantID, after.OnHand-after.Held-after.Allocated, before.OnHand-before.Held-before.Allocated)
	if err != nil {
		return err
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if rows != 1 {
		return usecase.ErrInventoryConflict
	}
	return nil
}
