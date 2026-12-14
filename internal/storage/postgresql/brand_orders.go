package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"srez/internal/entities"
	"srez/internal/usecase"
)

// Project facts about the shared order, without returning provider data or refund amounts.
const brandOrderProjection = `
 SELECT bo.id,bo.created_at,o.status AS lifecycle,(o.is_demo OR o.payment_sandbox) AS sandbox,o.cancelled_at,o.expired_at,o.paid_at,
 financial.state AS payment_state
 FROM brand_orders bo JOIN orders o ON o.id=bo.order_id
` + orderFinanceJoin

func (t *managementTx) ListBrandOrders(ctx context.Context, q usecase.BrandOrderQuery) ([]usecase.BrandOrder, error) {
	var anchor *time.Time
	if q.AfterID != 0 {
		var created time.Time
		err := t.tx.GetContext(ctx, &created, `SELECT created_at FROM brand_orders WHERE brand_id=$1 AND id=$2`, t.brandID, q.AfterID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, entities.ErrInvalidValue
		}
		if err != nil {
			return nil, err
		}
		anchor = &created
	}
	result := make([]usecase.BrandOrder, 0)
	err := t.tx.SelectContext(ctx, &result, `
 WITH page AS (
  SELECT projected.* FROM (`+brandOrderProjection+`
   WHERE bo.brand_id=$1
    AND ($2::bigint=0 OR bo.id=$2)
    AND ($3::timestamptz IS NULL OR bo.created_at >= $3)
    AND ($4::timestamptz IS NULL OR bo.created_at < $4)
    AND ($5::timestamptz IS NULL OR (bo.created_at,bo.id)<($5,$6::bigint))
    AND ($7='' OR o.status=$7)
    AND ($8='' OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=bo.order_id AND i.brand_id=bo.brand_id
      AND strpos(lower(i.product_name), lower($8))>0))
  ) projected WHERE $9='' OR payment_state=$9
  ORDER BY created_at DESC, id DESC LIMIT $10
 )
 SELECT page.*, amounts.total_kopecks, amounts.discount_kopecks, COALESCE(r.code,'') AS promo_code
 FROM page JOIN brand_orders bo ON bo.id=page.id AND bo.brand_id=$1
 CROSS JOIN LATERAL (
  SELECT SUM(i.subtotal_kopecks-i.discount_kopecks)::bigint AS total_kopecks,
    SUM(i.discount_kopecks)::bigint AS discount_kopecks
  FROM order_items i WHERE i.order_id=bo.order_id AND i.brand_id=bo.brand_id
 ) amounts
 LEFT JOIN order_promocode_redemptions r ON r.order_id=bo.order_id AND r.brand_id=bo.brand_id
 ORDER BY page.created_at DESC,page.id DESC`, t.brandID, q.Number, q.From, q.Until, anchor, q.AfterID, q.Lifecycle, q.Search, q.PaymentState, q.Limit+1)
	return result, err
}

func (t *managementTx) ReadBrandOrder(ctx context.Context, id, afterItem int64) (order usecase.BrandOrder, items []usecase.BrandOrderItem, err error) {
	err = t.tx.GetContext(ctx, &order, `
 SELECT projected.*, amounts.total_kopecks, amounts.discount_kopecks, COALESCE(r.code,'') AS promo_code
 FROM (`+brandOrderProjection+` WHERE bo.brand_id=$1 AND bo.id=$2) projected
 JOIN brand_orders bo ON bo.id=projected.id AND bo.brand_id=$1
 CROSS JOIN LATERAL (
  SELECT SUM(i.subtotal_kopecks-i.discount_kopecks)::bigint AS total_kopecks,
    SUM(i.discount_kopecks)::bigint AS discount_kopecks
  FROM order_items i WHERE i.order_id=bo.order_id AND i.brand_id=bo.brand_id
 ) amounts
 LEFT JOIN order_promocode_redemptions r ON r.order_id=bo.order_id AND r.brand_id=bo.brand_id`, t.brandID, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	if err != nil {
		return
	}
	items = make([]usecase.BrandOrderItem, 0)
	err = t.tx.SelectContext(ctx, &items, `
 SELECT i.id,i.product_name,i.color,i.size,i.quantity,i.unit_price_kopecks,i.subtotal_kopecks,i.discount_kopecks,
 CASE WHEN EXISTS (
  SELECT 1 FROM media_references r
  JOIN products p ON p.id=r.product_id AND p.brand_id=bo.brand_id AND p.status='published'
  JOIN brands b ON b.id=p.brand_id AND b.status='active'
  JOIN media_assets a ON a.id=r.asset_id AND a.state='ready' AND a.purpose='product_image'
  WHERE r.asset_id=i.snapshot_media_id AND r.purpose='product_image' AND r.product_id=i.product_id AND r.brand_id=bo.brand_id
 ) THEN '/media/assets/' || i.snapshot_media_id || '/content' END AS image_url
 FROM brand_orders bo JOIN order_items i ON i.order_id=bo.order_id AND i.brand_id=bo.brand_id
 WHERE bo.brand_id=$1 AND bo.id=$2 AND i.id>$3 ORDER BY i.id LIMIT 101`, t.brandID, id, afterItem)
	return
}
