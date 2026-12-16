package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/jmoiron/sqlx"
)

// CRMExportQueue only materializes local previews. It has no provider client.
type CRMExportQueue struct {
	DB          *sqlx.DB
	Environment string
	Brands      []int64
}

const exportRoute = `
 FROM crm_export_routes r
 JOIN crm_connections c ON (c.brand_id,c.provider,c.external_account_id)=(r.brand_id,r.provider,r.account_id)
 AND c.state='active'
 JOIN crm_bitrix24_settings s ON (s.brand_id,s.connection_id,s.account_id)=(c.brand_id,c.id,c.external_account_id)
`

const exportCandidate = `
 JOIN brand_orders bo ON bo.brand_id=r.brand_id
 JOIN orders o ON o.id=bo.order_id
` + orderFinanceJoin + `
 WHERE r.environment=$1 AND r.brand_id=$2 AND r.stopped_at IS NULL
 AND o.status='paid' AND o.paid_at>=r.started_at AND o.paid_at<=statement_timestamp()
 AND NOT o.is_demo AND NOT o.payment_sandbox AND (SELECT NOT demo FROM deployment_mode WHERE singleton)
 AND financial.verified
 AND NOT EXISTS (SELECT FROM brand_fulfillments f WHERE f.brand_order_id=bo.id
   AND (f.synthetic OR f.returned OR f.state IN ('cancelled','exception')))
`

const exportPaid = exportCandidate + ` AND financial.state='paid' AND NOT financial.present`

// Rescan the full active interval: captured_at is not a commit-order cursor.
// A refund already present at the first scan gets an owner-visible review
// record only. Neither Claim nor the simulator may pick up that record.
func (q CRMExportQueue) Reconcile(ctx context.Context, brand int64) error {
	_, err := q.DB.ExecContext(ctx, `
 INSERT INTO crm_order_exports(route_id,environment,brand_id,provider,account_id,brand_order_id,state,reconciliation_result)
 SELECT r.id,r.environment,r.brand_id,r.provider,r.account_id,bo.id,
 CASE WHEN financial.present THEN 'review' ELSE 'pending' END,
 CASE WHEN financial.present THEN 'refund' ELSE 'unchecked' END`+exportRoute+exportCandidate+`
 AND (financial.present OR financial.state='paid')
 AND NOT EXISTS (SELECT FROM crm_order_exports e WHERE
 (e.environment,e.brand_id,e.provider,e.brand_order_id)=(r.environment,r.brand_id,r.provider,bo.id))
 ORDER BY bo.id LIMIT 100 ON CONFLICT DO NOTHING`, q.Environment, brand)
	return err
}

type ExportLease struct{ ID, Version int64 }

// Both preview and delivery report a refund against the original payment,
// without disclosing the parent order or amounts from other brands.
const exportRefund = `EXISTS (SELECT FROM brand_orders bo
 JOIN payment_attempts pa ON pa.order_id=bo.order_id AND pa.status<>'canceled'
 JOIN payment_refunds pr ON pr.payment_id=pa.id
 WHERE bo.id=e.brand_order_id AND bo.brand_id=e.brand_id)`

func (q CRMExportQueue) Claim(ctx context.Context, brand int64) (ExportLease, error) {
	var l ExportLease
	err := q.DB.QueryRowContext(ctx, `
 WITH candidate AS (
 SELECT e.id`+exportRoute+`
 JOIN crm_order_exports e ON e.route_id=r.id
 WHERE r.environment=$1 AND r.brand_id=$2 AND r.stopped_at IS NULL
 AND e.state IN ('pending','running') AND e.next_at<=now()
 AND (e.lease_until IS NULL OR e.lease_until<=now())
 ORDER BY e.next_at,e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED
 ), taken AS (
 UPDATE crm_order_exports e SET state='running',version=version+1,attempts=attempts+1,
 lease_until=clock_timestamp()+interval '60 seconds'
 FROM candidate WHERE candidate.id=e.id RETURNING e.id,e.version
 ), expired AS (
 UPDATE crm_export_attempts a SET result='expired',finished_at=clock_timestamp()
 FROM taken t WHERE a.export_id=t.id AND a.version=t.version-1 AND a.result='running'
 )
 INSERT INTO crm_export_attempts(export_id,version,result)
 SELECT id,version,'running' FROM taken RETURNING export_id,version`, q.Environment, brand).Scan(&l.ID, &l.Version)
	return l, err
}

// A single snapshot for revalidation, brand-only rows and fenced completion.
func (q CRMExportQueue) Preview(ctx context.Context, brand int64, l ExportLease) error {
	return q.DB.QueryRowContext(ctx, `
 WITH target AS (
 SELECT e.* FROM crm_order_exports e WHERE e.environment=$1 AND e.brand_id=$2
 AND e.id=$3 AND e.version=$4 AND e.state='running' AND e.lease_until>clock_timestamp()
 FOR UPDATE
 `+exportPayload+` ), done AS (
 UPDATE crm_order_exports e SET preview=p.body,lease_until=NULL,
 state=CASE WHEN p.body IS NULL THEN 'review' ELSE 'preview' END,
 reconciliation_result=CASE WHEN p.body IS NOT NULL THEN 'local_verified'
   WHEN `+exportRefund+` THEN 'refund'
   ELSE 'ineligible' END
 FROM target t LEFT JOIN payload p ON true WHERE e.id=t.id AND e.version=t.version
 AND e.lease_until>clock_timestamp() RETURNING e.id,e.version,e.state
 )
 UPDATE crm_export_attempts a SET result=d.state,finished_at=clock_timestamp()
 FROM done d WHERE a.export_id=d.id AND a.version=d.version RETURNING a.export_id`,
		q.Environment, brand, l.ID, l.Version).Scan(&l.ID)
}

func (q CRMExportQueue) cycle(ctx context.Context, b int64) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := q.Reconcile(ctx, b); err != nil {
		return err
	}
	for i := 0; i < 100; i++ {
		l, err := q.Claim(ctx, b)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err = q.Preview(ctx, b, l); err != nil {
			return err
		}
	}
	return nil
}

func (q CRMExportQueue) Run(ctx context.Context, failed func()) {
	for {
		for _, b := range q.Brands {
			if ctx.Err() != nil {
				return
			}
			if q.cycle(ctx, b) != nil && ctx.Err() == nil {
				failed()
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(30 * time.Second):
		}
	}
}

const exportPayload = ` ), valid AS (
 SELECT bo.id,bo.order_id,bo.brand_id,o.total_kopecks,s.category_id,s.stage_id,s.key_field,s.responsible_id,
 concat_ws(':',r.environment,r.brand_id,r.provider,r.account_id,bo.id) AS stable_key
 ` + exportRoute + exportPaid + `
 AND (r.id,bo.id)=(SELECT route_id,brand_order_id FROM target)
 AND o.total_kopecks=(SELECT sum(subtotal_kopecks-discount_kopecks) FROM order_items WHERE order_id=o.id)
 ), payload AS (
 SELECT jsonb_build_object('brandOrderId',v.id,'brandId',v.brand_id,'key',v.stable_key,
 'title','SREZ · заказ бренда №'||v.id,'payment','paid','categoryId',v.category_id,
 'stageId',v.stage_id,'keyField',v.key_field,'responsibleId',v.responsible_id,
 'totalKopecks',p.total,'items',p.items) AS body
 FROM valid v CROSS JOIN LATERAL (
 SELECT sum(i.subtotal_kopecks-i.discount_kopecks) total,
 jsonb_agg(jsonb_build_object('id',i.id,'name',i.product_name,'color',i.color,'size',i.size,
 'quantity',i.quantity,'subtotalKopecks',i.subtotal_kopecks,'discountKopecks',i.discount_kopecks,
 'rows',CASE WHEN d.rest=0 THEN jsonb_build_array(jsonb_build_array(i.quantity,d.price))
 ELSE jsonb_build_array(jsonb_build_array(d.rest,d.price+1),jsonb_build_array(i.quantity-d.rest,d.price)) END)
 ORDER BY i.id) items
 FROM order_items i CROSS JOIN LATERAL (SELECT
 (i.subtotal_kopecks-i.discount_kopecks)/i.quantity price,
 (i.subtotal_kopecks-i.discount_kopecks)%i.quantity rest) d
 WHERE i.order_id=v.order_id AND i.brand_id=v.brand_id
 ) p WHERE p.total>0
`
