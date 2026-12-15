package postgresql

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"srez/internal/usecase"
)

const inventoryVariantProjection = "SELECT " + inventoryVariantFields
const inventoryVariantFields = `v.id,p.id AS product_id,p.name AS product_name,c.color,v.size,v.sku,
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

// A single statement gives the aggregate, revision and requested size slice
// the same MVCC snapshot. Only the selected color IDs need full aggregation.
func (t *managementTx) ListInventoryGroups(ctx context.Context, q usecase.InventoryGroupQuery) ([]usecase.InventoryGroup, error) {
	order, condition := " ASC", "product_color_id > $6"
	if q.Back {
		order, condition = " DESC", "product_color_id < $6"
	}
	sizes := ""
	if q.ColorID != 0 {
		condition = "product_color_id = $8"
		sizes = `, (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]'::jsonb)
 FROM (SELECT * FROM matched WHERE product_color_id=$8 AND id>$6 ORDER BY id LIMIT $7) s) AS sizes`
	}
	args := []any{t.brandID, usecase.InventoryLowStockThreshold, q.Search, q.Reconciliation, q.LowOnly, q.AfterID, q.Limit + 1}
	if q.ColorID != 0 {
		args = append(args, q.ColorID)
	}
	var rows []struct {
		usecase.InventoryGroup
		Raw []byte `db:"sizes"`
	}
	err := t.tx.SelectContext(ctx, &rows, `
WITH matched AS NOT MATERIALIZED (
 SELECT i.*,available <= $2 AS low_stock FROM (
 SELECT c.id AS product_color_id,`+inventoryVariantFields+`
 AND ($3='' OR strpos(lower(p.name),lower($3))>0 OR strpos(lower(v.sku),lower($3))>0)
 ) i WHERE ($4='' OR reconciliation=$4) AND (NOT $5::boolean OR available<=$2)
), selected AS MATERIALIZED (
 SELECT DISTINCT product_color_id FROM matched WHERE `+condition+`
 ORDER BY product_color_id`+order+` LIMIT $7
)
SELECT m.product_color_id,m.product_id,m.product_name,m.color,
 count(*) AS size_count,sum(m.available)::text AS available,
 count(*) FILTER (WHERE m.reconciliation='active') AS active_count,
 bool_or(m.available=0) AS has_zero,bool_or(m.low_stock) AS low_stock,
 md5(string_agg(md5(m::text),'' ORDER BY m.id)) AS revision`+sizes+`
 FROM selected JOIN matched m USING(product_color_id)
 GROUP BY m.product_color_id,m.product_id,m.product_name,m.color
 ORDER BY m.product_color_id`+order, args...)
	if err != nil {
		return nil, err
	}
	groups := make([]usecase.InventoryGroup, len(rows))
	for i, row := range rows {
		groups[i] = row.InventoryGroup
		if q.ColorID != 0 {
			if err := json.Unmarshal(row.Raw, &groups[i].Sizes); err != nil {
				return nil, err
			}
		}
	}
	return groups, nil
}
