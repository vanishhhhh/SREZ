package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"srez/internal/entities"

	"srez/internal/usecase"
)

// A dashboard holds only a shared membership lock. Management writes still
// lock the membership exclusively before changing grants, while checkout does
// not need this row. This avoids holding the catalog write lock for aggregates.
func (s *Management) WithinDashboard(ctx context.Context, brand int64, fn func(usecase.DashboardTx) error) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = fn(&dashboardReader{managementTx{tx, brand}}); err != nil {
		return err
	}
	return tx.Commit()
}

type dashboardReader struct{ managementTx }

func (t *dashboardReader) Membership(ctx context.Context, uid int64) (*entities.BrandMembership, error) {
	var locked int64
	err := t.tx.GetContext(ctx, &locked, `SELECT user_id FROM brand_memberships
 WHERE brand_id=$1 AND user_id=$2 FOR SHARE`, t.brandID, uid)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// A fresh statement sees grants committed by a writer we waited on.
	return t.readMembership(ctx, uid, "")
}

func (t *managementTx) DashboardFinance(ctx context.Context, period usecase.DashboardRange) (*usecase.DashboardFinance, error) {
	// Migrations constrain attempts to test=true and paid orders to sandbox.
	// Reporting a commercial zero would imply that commercial capture is observable.
	result := &usecase.DashboardFinance{Demo: usecase.DashboardSales{Trend: []usecase.DashboardDay{}}}
	err := t.tx.SelectContext(ctx, &result.Demo.Trend, `
 WITH facts AS (
   SELECT (bo.created_at AT TIME ZONE 'UTC')::date AS day, bo.order_id, bo.brand_id,
     financial.verified AS paid, financial.present AS refund
   FROM brand_orders bo
   JOIN orders o ON o.id=bo.order_id
 `+orderFinanceJoin+`
   WHERE bo.brand_id=$1 AND bo.created_at >= $2 AND bo.created_at < $3
     AND (o.is_demo OR o.payment_sandbox)
 )
 SELECT to_char(day,'YYYY-MM-DD') AS day, count(*) AS orders,
   count(*) FILTER(WHERE paid) AS paid,
   COALESCE(sum((SELECT sum(i.subtotal_kopecks) FROM order_items i
     WHERE i.order_id=facts.order_id AND i.brand_id=facts.brand_id)) FILTER(WHERE paid),0)::text AS gross_kopecks,
   count(*) FILTER(WHERE refund) AS unallocated_refund_orders
 FROM facts GROUP BY day ORDER BY day`, t.brandID, period.From, period.Until)
	if err != nil {
		return nil, err
	}
	var total big.Int
	for _, day := range result.Demo.Trend {
		result.Demo.Orders += day.Orders
		result.Demo.Paid += day.Paid
		result.Demo.UnallocatedRefundOrders += day.UnallocatedRefundOrders
		value, ok := new(big.Int).SetString(day.GrossKopecks, 10)
		if !ok {
			return nil, usecase.ErrConflict
		}
		total.Add(&total, value)
	}
	result.Demo.GrossKopecks = total.String()
	return result, nil
}

func (t *managementTx) DashboardCatalog(ctx context.Context) (*usecase.DashboardCatalog, error) {
	var result usecase.DashboardCatalog
	err := t.tx.GetContext(ctx, &result, `
 SELECT (SELECT count(*) FROM brand_follows WHERE brand_id=$1) AS followers, count(*) FILTER(WHERE status='published') AS published,
   count(*) FILTER(WHERE status='draft') AS draft,
   count(*) FILTER(WHERE status='hidden') AS hidden
 FROM products WHERE brand_id=$1`, t.brandID)
	return &result, err
}

func (t *managementTx) DashboardInventory(ctx context.Context) (*usecase.DashboardInventory, error) {
	var result usecase.DashboardInventory
	err := t.tx.GetContext(ctx, &result, `
 SELECT count(*) AS variants, count(*) FILTER(WHERE available BETWEEN 1 AND $2) AS low_stock,
   count(*) FILTER(WHERE available=0) AS unavailable,
   count(*) FILTER(WHERE reconciliation='active') AS active,
   count(*) FILTER(WHERE reconciliation<>'active') AS unreconciled
 FROM (`+inventoryVariantProjection+`) inventory`, t.brandID, usecase.InventoryLowStockThreshold)
	return &result, err
}

func (t *managementTx) DashboardFulfillment(ctx context.Context, period usecase.DashboardRange) (*[]usecase.DashboardWorkload, error) {
	result := []usecase.DashboardWorkload{}
	err := t.tx.SelectContext(ctx, &result, `
 SELECT (o.is_demo OR o.payment_sandbox OR f.synthetic) AS demo,
   CASE WHEN f.returned THEN 'returned' ELSE f.state END AS state, count(*) AS orders
 FROM brand_orders bo JOIN orders o ON o.id=bo.order_id
 JOIN brand_fulfillments f ON f.brand_order_id=bo.id
 WHERE bo.brand_id=$1 AND bo.created_at >= $2 AND bo.created_at < $3
 GROUP BY 1,2 ORDER BY 1,2`, t.brandID, period.From, period.Until)
	return &result, err
}
