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
	trend := []usecase.DashboardDay{}
	err := t.tx.SelectContext(ctx, &trend, `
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
   COALESCE(sum((SELECT sum(i.discount_kopecks) FROM order_items i WHERE i.order_id=facts.order_id AND i.brand_id=facts.brand_id)) FILTER(WHERE paid),0)::text AS discount_kopecks,
   count(*) FILTER(WHERE refund) AS unallocated_refund_orders
 FROM facts GROUP BY day ORDER BY day`, t.brandID, period.From, period.Until)
	if err != nil {
		return nil, err
	}
	return dashboardTotals(trend)
}

// A reporting period can exceed int64 even when each order fits in int64.
func dashboardTotals(trend []usecase.DashboardDay) (*usecase.DashboardFinance, error) {
	result := &usecase.DashboardFinance{Demo: usecase.DashboardSales{Trend: trend}}
	var total, discounts big.Int
	for i := range result.Demo.Trend {
		day := &result.Demo.Trend[i]
		result.Demo.Orders += day.Orders
		result.Demo.Paid += day.Paid
		result.Demo.UnallocatedRefundOrders += day.UnallocatedRefundOrders
		value, ok := new(big.Int).SetString(day.GrossKopecks, 10)
		if !ok {
			return nil, usecase.ErrConflict
		}
		discount, ok := new(big.Int).SetString(day.DiscountKopecks, 10)
		if !ok || discount.Sign() < 0 || discount.Cmp(value) > 0 {
			return nil, usecase.ErrConflict
		}
		day.NetKopecks = new(big.Int).Sub(value, discount).String()
		discounts.Add(&discounts, discount)
		total.Add(&total, value)
	}
	result.Demo.DiscountKopecks = discounts.String()
	result.Demo.NetKopecks = new(big.Int).Sub(&total, &discounts).String()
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

func (t *dashboardReader) PromoStats(ctx context.Context, id int64, period usecase.DashboardRange) (v usecase.PromoStats, err error) {
	err = t.tx.GetContext(ctx, &v, `
 WITH usage AS (
 SELECT r.*, r.state='consumed' AND r.settled_at >= $3 AND r.settled_at < $4
 AND (o.payment_sandbox OR o.is_demo) AS confirmed
 FROM order_promocode_redemptions r JOIN orders o ON o.id=r.order_id
 WHERE r.brand_id=$1 AND r.promocode_id=$2 AND r.state IN ('held','consumed'))
 SELECT count(*) FILTER(WHERE confirmed) AS confirmed,
 count(DISTINCT buyer_id) FILTER(WHERE confirmed) AS buyers,
 coalesce(sum(discount_kopecks) FILTER(WHERE confirmed),0)::text AS discount,
 count(*) FILTER(WHERE state='held') AS held,
 p.total_limit-count(u.order_id) AS remaining
 FROM promocodes p JOIN brands b ON b.id=p.brand_id
 LEFT JOIN usage u ON u.promocode_id=p.id AND u.brand_id=p.brand_id
 WHERE p.brand_id=$1 AND p.id=$2 GROUP BY p.id`, t.brandID, id, period.From, period.Until)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	return
}
