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
 CASE
  WHEN COALESCE(pay.review,false) THEN 'manual_review'
  WHEN COALESCE(pay.refund_pending,false) THEN 'refund_pending'
  WHEN pay.captured>0 AND pay.refunded=pay.captured THEN 'refunded'
  WHEN COALESCE(pay.refund_canceled,false) THEN 'manual_review'
  WHEN pay.refunded>0 AND pay.refunded<pay.captured THEN 'partially_refunded'
  WHEN COALESCE(pay.late,false) OR pay.refunded>COALESCE(pay.captured,0) THEN 'manual_review'
  WHEN o.status='paid' AND COALESCE(pay.settled,false) THEN 'paid'
  WHEN o.status='paid' THEN 'manual_review'
  WHEN COALESCE(pay.pending,false) THEN 'pending'
  ELSE 'unpaid'
 END AS payment_state
 FROM brand_orders bo JOIN orders o ON o.id=bo.order_id
 LEFT JOIN LATERAL (
  SELECT bool_or(p.status='manual_review' OR COALESCE(r.review,false)
    OR (p.status IN ('succeeded','late_succeeded') AND (p.provider_id IS NULL OR NOT p.test OR p.amount_kopecks<>o.total_kopecks))) AS review,
   bool_or(r.pending) AS refund_pending,
   bool_or(r.canceled) AS refund_canceled,
   bool_or(p.status='late_succeeded') AS late,
   bool_or(p.status='succeeded' AND p.provider_id IS NOT NULL AND p.test AND p.amount_kopecks=o.total_kopecks) AS settled,
   bool_or(p.status IN ('creating','pending','waiting_for_capture')) AS pending,
   SUM(p.amount_kopecks) FILTER (WHERE p.status IN ('succeeded','late_succeeded') AND p.provider_id IS NOT NULL AND p.test AND p.amount_kopecks=o.total_kopecks) AS captured,
   COALESCE(SUM(r.refunded),0) AS refunded
  FROM payment_attempts p
  LEFT JOIN LATERAL (
   SELECT bool_or(status='manual_review') AS review,
    bool_or(status IN ('creating','pending')) AS pending,
    bool_or(status='canceled') AS canceled,
    SUM(amount_kopecks) FILTER (WHERE status='succeeded' AND provider_id IS NOT NULL) AS refunded
   FROM payment_refunds WHERE payment_id=p.id
  ) r ON true WHERE p.order_id=o.id AND p.status<>'canceled'
 ) pay ON true
`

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
 SELECT page.*, (SELECT SUM(i.subtotal_kopecks)::bigint FROM order_items i
   WHERE i.order_id=bo.order_id AND i.brand_id=bo.brand_id) AS total_kopecks
 FROM page JOIN brand_orders bo ON bo.id=page.id AND bo.brand_id=$1
 ORDER BY page.created_at DESC,page.id DESC`, t.brandID, q.Number, q.From, q.Until, anchor, q.AfterID, q.Lifecycle, q.Search, q.PaymentState, q.Limit+1)
	return result, err
}

func (t *managementTx) ReadBrandOrder(ctx context.Context, id, afterItem int64) (order usecase.BrandOrder, items []usecase.BrandOrderItem, err error) {
	err = t.tx.GetContext(ctx, &order, `
 SELECT projected.*, (SELECT SUM(i.subtotal_kopecks)::bigint FROM order_items i
   WHERE i.order_id=bo.order_id AND i.brand_id=bo.brand_id) AS total_kopecks
 FROM (`+brandOrderProjection+` WHERE bo.brand_id=$1 AND bo.id=$2) projected
 JOIN brand_orders bo ON bo.id=projected.id AND bo.brand_id=$1`, t.brandID, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	if err != nil {
		return
	}
	items = make([]usecase.BrandOrderItem, 0)
	err = t.tx.SelectContext(ctx, &items, `
 SELECT i.id,i.product_name,i.color,i.size,i.quantity,i.unit_price_kopecks,i.subtotal_kopecks,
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
