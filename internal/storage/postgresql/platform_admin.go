package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/jmoiron/sqlx"
	"srez/internal/usecase"
)

type PlatformAdmin struct{ db *sqlx.DB }

func NewPlatformAdmin(db *sqlx.DB) *PlatformAdmin { return &PlatformAdmin{db: db} }

type platformReader struct{ tx *sqlx.Tx }

func (s *PlatformAdmin) WithinPlatform(ctx context.Context, uid int64, fn func(string, usecase.PlatformReader) error) error {
	tx, err := s.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var role string
	err = tx.GetContext(ctx, &role, `SELECT p.role FROM platform_roles p
 JOIN users u ON u.id=p.user_id AND u.email_verified_at IS NOT NULL
 WHERE p.user_id=$1 AND NOT EXISTS (
   SELECT FROM brand_memberships m WHERE m.user_id=p.user_id AND m.role='owner' AND m.status='active')
 FOR SHARE OF p`, uid)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrForbidden
	}
	if err != nil {
		return err
	}
	if err = fn(role, platformReader{tx}); err != nil {
		return err
	}
	return tx.Commit()
}

// One fact per parent. A verified capture is independent of the refund state.
const platformFacts = `SELECT o.id,o.created_at AS created,o.total_kopecks::text AS total,o.status,
 CASE WHEN financial.verified AND attempt.origin='unknown' THEN 'manual_review' ELSE financial.state END AS payment,
 financial.verified AND attempt.origin<>'unknown' AS verified,
 CASE WHEN attempt.origin<>'unknown' THEN financial.confirmed ELSE 0 END::text AS refunded,
 CASE WHEN financial.verified AND attempt.origin<>'unknown' THEN o.paid_at END AS paid_at,
 CASE WHEN attempt.origin='simulation' THEN 'simulation'
    WHEN financial.verified AND attempt.origin='yookassa_test' THEN 'test_capture' ELSE 'unverified' END AS basis
 FROM orders o LEFT JOIN payment_attempts attempt ON attempt.order_id=o.id AND attempt.status<>'canceled' ` + orderFinanceJoin

const platformFrom = `(NULLIF($1::text,'')::date::timestamp AT TIME ZONE 'Europe/Moscow')`
const platformUntil = `(NULLIF($2::text,'')::date::timestamp AT TIME ZONE 'Europe/Moscow')`
const createdPeriod = `created >= COALESCE(` + platformFrom + `,'-infinity') AND created < COALESCE(` + platformUntil + `,'infinity')`
const paidPeriod = `paid_at >= COALESCE(` + platformFrom + `,'-infinity') AND paid_at < COALESCE(` + platformUntil + `,'infinity')`

// A brand filter selects its historical lines while retaining one row per order.
const scopedFacts = `WITH facts AS (` + platformFacts + `), scoped AS (
 SELECT f.*, (` + createdPeriod + `) AS opened, verified AND (` + paidPeriod + `) AS captured,
 CASE WHEN $3::bigint=0 THEN total::numeric ELSE
 (SELECT sum(i.subtotal_kopecks-i.discount_kopecks) FROM order_items i WHERE i.order_id=f.id AND i.brand_id=$3) END AS amount
 FROM facts f WHERE $3=0 OR EXISTS (SELECT FROM brand_orders bo WHERE bo.order_id=f.id AND bo.brand_id=$3)
 ) `
const captureTotals = `count(*) FILTER(WHERE captured AND basis='test_capture') AS confirmed,
 count(*) FILTER(WHERE captured AND basis='simulation') AS simulated,
 COALESCE(sum(amount) FILTER(WHERE captured AND basis='test_capture'),0)::text AS turnover,
 COALESCE(sum(amount) FILTER(WHERE captured AND basis='simulation'),0)::text AS sim_turnover`

func (r platformReader) Summary(ctx context.Context, f usecase.PlatformFilter) (usecase.PlatformSummary, error) {
	out := usecase.PlatformSummary{Trend: []usecase.PlatformDay{}}
	err := r.tx.GetContext(ctx, &out, scopedFacts+`SELECT (SELECT count(*) FROM brands WHERE $3=0 OR id=$3) AS brands,
 count(*) FILTER(WHERE opened) AS orders,
 count(*) FILTER(WHERE opened AND status='cancelled') AS cancelled,
 count(*) FILTER(WHERE opened AND refunded::numeric>0) AS refunded,
 count(*) FILTER(WHERE opened AND payment='manual_review') AS review,
 `+captureTotals+` FROM scoped`, f.From, f.Until, f.BrandID)
	if err != nil {
		return out, err
	}
	// A checkout and its capture can fall on different Moscow calendar days.
	err = r.tx.SelectContext(ctx, &out.Trend, scopedFacts+`, events AS (
 SELECT created AS event_time,false AS captured,basis,amount FROM scoped WHERE opened
 UNION ALL SELECT paid_at,true,basis,amount FROM scoped WHERE captured
 ) SELECT to_char(event_time AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD') AS date,
 count(*) FILTER(WHERE NOT captured) AS orders, `+captureTotals+` FROM events GROUP BY 1 ORDER BY 1`, f.From, f.Until, f.BrandID)
	return out, err
}

func platformPage[T any](items []T, limit int, id func(T) int64) usecase.PlatformPage[T] {
	out := usecase.PlatformPage[T]{Items: items}
	if len(items) > limit {
		out.Items = items[:limit]
		out.NextCursor = strconv.FormatInt(id(items[limit-1]), 10)
	}
	return out
}

const platformOrderFields = `SELECT f.*,
 (SELECT count(*) FROM brand_orders bo WHERE bo.order_id=f.id) AS brand_count,
 COALESCE((SELECT COALESCE(NULLIF(bo.snapshot_brand_name,''),b.name) FROM brand_orders bo
 LEFT JOIN brands b ON b.id=bo.brand_id WHERE bo.order_id=f.id ORDER BY bo.id LIMIT 1),'') AS brand_name,
 (SELECT COALESCE(sum(quantity),0) FROM order_items i WHERE i.order_id=f.id) AS quantity FROM (` + platformFacts + `) f `

func (r platformReader) Orders(ctx context.Context, f usecase.PlatformFilter) (usecase.PlatformPage[usecase.PlatformOrderRow], error) {
	rows := []usecase.PlatformOrderRow{}
	period := createdPeriod
	if f.Capture != "" {
		period = paidPeriod
	}
	order := `f.id<$8) ORDER BY f.id DESC`
	if f.Ascending {
		order = `f.id>$8) ORDER BY f.id ASC`
	}
	err := r.tx.SelectContext(ctx, &rows, platformOrderFields+`WHERE `+period+`
 AND ($3::bigint=0 OR f.id=$3)
 AND (($4::bigint=0 AND $5::bigint=0) OR EXISTS(SELECT FROM brand_orders bo
   WHERE bo.order_id=f.id AND ($4=0 OR bo.id=$4) AND ($5=0 OR bo.brand_id=$5)))
 AND ($6::text='' OR status=$6) AND ($7::text='' OR payment=$7)
 AND ($10::text='' OR (verified AND basis=$10)) AND ($8::bigint=0 OR `+order+` LIMIT $9`,
		f.From, f.Until, f.OrderID, f.BrandOrderID, f.BrandID, f.Status, f.PaymentState, f.Before, f.Limit+1, f.Capture)
	return platformPage(rows, f.Limit, func(o usecase.PlatformOrderRow) int64 { return o.ID }), err
}

// Aggregate line snapshots per suborder before adding brand statistics.
// Product counts are independent of historical order lines.
const platformBrandFields = `SELECT b.id,b.name,b.slug,b.status,b.created_at AS created,
 (SELECT count(*) FROM products p WHERE p.brand_id=b.id) AS products,
 stats.* FROM brands b
 CROSS JOIN LATERAL (
 SELECT count(*) FILTER(WHERE opened) AS orders, ` + captureTotals + ` FROM (
 SELECT (` + createdPeriod + `) AS opened, f.verified AND (` + paidPeriod + `) AS captured, f.basis,
 (SELECT sum(i.subtotal_kopecks-i.discount_kopecks) FROM order_items i
 WHERE i.order_id=bo.order_id AND i.brand_id=bo.brand_id) AS amount
 FROM brand_orders bo JOIN (` + platformFacts + `) f ON f.id=bo.order_id
 WHERE bo.brand_id=b.id
 ) brand_sales
 ) stats `

func (r platformReader) BrandOptions(ctx context.Context, f usecase.PlatformFilter) (usecase.PlatformPage[usecase.PlatformBrandOption], error) {
	rows := []usecase.PlatformBrandOption{}
	err := r.tx.SelectContext(ctx, &rows, `SELECT id,name FROM brands WHERE ($1::bigint=0 OR id<$1)
 AND ($2::text='' OR id::text=$2 OR strpos(lower(name),lower($2))>0)
 AND ($3::bigint=0 OR id=$3) ORDER BY id DESC LIMIT $4`, f.Before, f.Search, f.BrandID, f.Limit+1)
	return platformPage(rows, f.Limit, func(b usecase.PlatformBrandOption) int64 { return b.ID }), err
}

func (r platformReader) Brands(ctx context.Context, f usecase.PlatformFilter) (usecase.PlatformPage[usecase.PlatformBrandRow], error) {
	rows := []usecase.PlatformBrandRow{}
	if f.Activity {
		// Limit the expensive payment and line aggregations to the visible brands.
		err := r.tx.SelectContext(ctx, &rows, `WITH ranked AS MATERIALIZED (
 SELECT b.id,count(parent.id) AS n FROM brands b LEFT JOIN brand_orders bo ON bo.brand_id=b.id
 LEFT JOIN orders parent ON parent.id=bo.order_id AND parent.created_at>=coalesce(`+platformFrom+`,'-infinity') AND parent.created_at<coalesce(`+platformUntil+`,'infinity')
 WHERE ($3::bigint=0 OR b.id=$3) AND ($4::text='' OR strpos(lower(b.name),lower($4))>0 OR strpos(lower(b.slug),lower($4))>0)
 AND ($5::text='' OR b.status=$5) GROUP BY b.id ORDER BY n DESC,b.id DESC LIMIT $6)
 `+platformBrandFields+`JOIN ranked ON ranked.id=b.id ORDER BY ranked.n DESC,b.id DESC`, f.From, f.Until, f.BrandID, f.Search, f.Status, f.Limit)
		return usecase.PlatformPage[usecase.PlatformBrandRow]{Items: rows}, err
	}
	err := r.tx.SelectContext(ctx, &rows, platformBrandFields+`WHERE ($3::bigint=0 OR b.id<$3)
 AND ($5::text='' OR strpos(lower(b.name),lower($5))>0 OR strpos(lower(b.slug),lower($5))>0)
 AND ($6::text='' OR b.status=$6) AND ($7::bigint=0 OR b.id=$7)
 ORDER BY b.id DESC LIMIT $4`, f.From, f.Until, f.Before, f.Limit+1, f.Search, f.Status, f.BrandID)
	return platformPage(rows, f.Limit, func(b usecase.PlatformBrandRow) int64 { return b.ID }), err
}

func (r platformReader) Brand(ctx context.Context, f usecase.PlatformFilter) (usecase.PlatformBrandRow, error) {
	var b usecase.PlatformBrandRow
	err := r.tx.GetContext(ctx, &b, platformBrandFields+"WHERE b.id=$3", f.From, f.Until, f.ID)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	return b, err
}

func (r platformReader) Order(ctx context.Context, id int64) (usecase.PlatformOrderDetail, error) {
	out := usecase.PlatformOrderDetail{Brands: []usecase.PlatformSuborder{}, Refunds: []usecase.PlatformRefund{}, Events: []usecase.PlatformEvent{}}
	err := r.tx.GetContext(ctx, &out.PlatformOrderRow, platformOrderFields+"WHERE f.id=$1", id)
	if errors.Is(err, sql.ErrNoRows) {
		return out, usecase.ErrResourceHidden
	}
	if err != nil {
		return out, err
	}
	err = r.tx.SelectContext(ctx, &out.Brands, `SELECT bo.id,bo.brand_id,
 COALESCE(NULLIF(bo.snapshot_brand_name,''),b.name,'') AS name,
 COALESCE(sum(i.subtotal_kopecks),0)::text AS gross,
 COALESCE(sum(i.discount_kopecks),0)::text AS discount,
 COALESCE(sum(i.subtotal_kopecks-i.discount_kopecks),0)::text AS total
 FROM brand_orders bo LEFT JOIN brands b ON b.id=bo.brand_id
 LEFT JOIN order_items i ON i.order_id=bo.order_id AND i.brand_id=bo.brand_id
 WHERE bo.order_id=$1 GROUP BY bo.id,b.name ORDER BY bo.id`, id)
	if err != nil {
		return out, err
	}
	var items []usecase.PlatformItem
	err = r.tx.SelectContext(ctx, &items, `SELECT id,brand_id,product_id,product_name AS name,color,size,quantity,
 CASE WHEN EXISTS (
 SELECT 1 FROM media_references r
 JOIN products p ON p.id=r.product_id AND p.brand_id=i.brand_id AND p.status='published'
 JOIN brands b ON b.id=p.brand_id AND b.status='active'
 JOIN media_assets a ON a.id=r.asset_id AND a.state='ready' AND a.purpose='product_image'
 WHERE r.asset_id=i.snapshot_media_id AND r.purpose='product_image' AND r.product_id=i.product_id AND r.brand_id=i.brand_id
 ) THEN '/media/assets/' || i.snapshot_media_id || '/content' ELSE '' END AS image,
 unit_price_kopecks::text AS unit,subtotal_kopecks::text AS gross,discount_kopecks::text AS discount,
 (subtotal_kopecks-discount_kopecks)::text AS total FROM order_items i WHERE order_id=$1 ORDER BY id`, id)
	if err != nil {
		return out, err
	}
	byBrand := make(map[int64]*usecase.PlatformSuborder, len(out.Brands))
	for i := range out.Brands {
		b := &out.Brands[i]
		b.Items = []usecase.PlatformItem{}
		byBrand[b.BrandID] = b
	}
	for _, item := range items {
		b := byBrand[item.BrandID]
		if b == nil {
			return out, errors.New("missing brand order")
		}
		b.Items = append(b.Items, item)
	}
	err = r.tx.SelectContext(ctx, &out.Refunds, `SELECT r.created_at AS created,r.status,r.amount_kopecks::text AS amount,
 (p.origin<>'unknown' AND r.status='succeeded' AND COALESCE(r.provider_id,'')<>'' AND p.status<>'canceled') AS confirmed
 FROM payment_refunds r JOIN payment_attempts p ON p.id=r.payment_id
 WHERE p.order_id=$1 ORDER BY r.created_at,r.id`, id)
	if err != nil {
		return out, err
	}
	err = r.tx.SelectContext(ctx, &out.Events, `SELECT "at",kind,suborder FROM (SELECT e.ts AS "at",e.kind,NULL::bigint AS suborder FROM orders o
 CROSS JOIN LATERAL (VALUES(o.created_at,'order.created'),(o.paid_at,'order.paid'),
 (o.cancelled_at,'order.cancelled'),(o.expired_at,'order.expired')) e(ts,kind)
 WHERE o.id=$1 AND e.ts IS NOT NULL
 UNION ALL
 SELECT op.created_at, 'payment.' || CASE WHEN op.operation IN (
 'create_requested','pending','succeeded','canceled','manual_review','late_succeeded',
 'waiting_for_capture','operator_refund_requested','refund_succeeded','refund_pending',
 'refund_canceled','late_refund_requested','manual_reconciliation_required')
 THEN op.operation ELSE 'operation' END,NULL
 FROM payment_operations op JOIN payment_attempts p ON p.id=op.payment_id WHERE p.order_id=$1
 UNION ALL
 SELECT fe.created_at,'fulfillment.'||fe.action,fe.brand_order_id
 FROM brand_fulfillment_events fe JOIN brand_orders bo ON bo.id=fe.brand_order_id WHERE bo.order_id=$1
 ) history ORDER BY "at",CASE kind WHEN 'order.created' THEN 0 WHEN 'payment.create_requested' THEN 1
 WHEN 'order.paid' THEN 3 WHEN 'payment.operator_refund_requested' THEN 4 WHEN 'payment.late_refund_requested' THEN 4
 ELSE CASE WHEN kind LIKE 'payment.refund_%' THEN 5 ELSE 2 END END,kind,suborder`, id)
	return out, err
}
