package postgresql

import (
	"context"
	"database/sql"
	"errors"

	"srez/internal/usecase"
)

const inventoryVariantProjection = `
 SELECT v.id,p.id AS product_id,p.name AS product_name,c.color,v.size,v.sku,
        COALESCE(b.available,v.stock) AS available,b.on_hand,b.held,b.allocated,b.version,
        CASE WHEN b.variant_id IS NULL THEN 'unreconciled' ELSE 'active' END AS reconciliation
 FROM products p JOIN product_colors c ON c.product_id=p.id
 JOIN product_variants v ON v.product_color_id=c.id
 LEFT JOIN inventory_balances b ON b.brand_id=p.brand_id AND b.variant_id=v.id AND b.activated_at IS NOT NULL
 WHERE p.brand_id=$1
`

func (t *managementTx) ListInventoryVariants(ctx context.Context, q usecase.InventoryQuery) ([]usecase.InventoryVariant, error) {
	rows := make([]usecase.InventoryVariant, 0)
	err := t.tx.SelectContext(ctx, &rows, `
 SELECT i.*, i.available <= $2 AS low_stock FROM (`+inventoryVariantProjection+`
 AND v.id>$3 AND ($4='' OR strpos(lower(p.name),lower($4))>0 OR strpos(lower(v.sku),lower($4))>0)
 ) i WHERE ($5='' OR i.reconciliation=$5) AND (NOT $6::boolean OR i.available<=$2)
 ORDER BY i.id LIMIT $7`, t.brandID, usecase.InventoryLowStockThreshold, q.AfterID, q.Search, q.Reconciliation, q.LowOnly, q.Limit+1)
	return rows, err
}

func (t *managementTx) ReadInventoryVariant(ctx context.Context, id int64) (row usecase.InventoryVariant, err error) {
	err = t.tx.GetContext(ctx, &row, `SELECT i.*, i.available <= $2 AS low_stock FROM (`+inventoryVariantProjection+` AND v.id=$3) i`, t.brandID, usecase.InventoryLowStockThreshold, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	return
}

func (t *managementTx) ListInventoryMovements(ctx context.Context, variant, after int64, limit int) ([]usecase.InventoryMovement, error) {
	rows := make([]usecase.InventoryMovement, 0)
	err := t.tx.SelectContext(ctx, &rows, `
 SELECT id,kind,on_hand_delta,held_delta,allocated_delta,reason_code,created_at,
        CASE WHEN actor_user_id IS NULL THEN 'system' ELSE 'operator' END AS actor_kind
 FROM inventory_movements AS movement
 WHERE brand_id=$1 AND variant_id=$2 AND ($3::bigint=0 OR id<$3)
 AND (command IS NULL OR EXISTS (SELECT 1 FROM inventory_balances AS balance
     WHERE balance.brand_id=movement.brand_id AND balance.variant_id=movement.variant_id AND balance.activated_at IS NOT NULL))
 ORDER BY id DESC LIMIT $4`, t.brandID, variant, after, limit)
	return rows, err
}
