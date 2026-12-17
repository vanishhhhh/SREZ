//go:build crm_workspace_fixture

package moysklad

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/jmoiron/sqlx"

	"srez/internal/storage/postgresql"
	"srez/internal/testsupport"
	"srez/internal/usecase"
)

// Seed only this disposable browser schema after a real connection is saved.
// The UI must get both statuses from the owner API, without intercepting GET.
func workspaceDeliveries(ctx context.Context, db *sqlx.DB, service *usecase.CRM, owner, brand int64) error {
	env := service.SimulationEnvironment
	for {
		var route int64
		err := db.GetContext(ctx, &route, `INSERT INTO crm_export_routes(environment,brand_id,account_id,simulator_work_stage)
 SELECT $1,brand_id,account_id,'C7:PREPARATION' FROM crm_bitrix24_settings WHERE brand_id=$2 RETURNING id`, env, brand)
		if err == nil {
			break
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
	}
	for i := 1; i <= 2; i++ {
		_, err := db.ExecContext(ctx, `
 WITH parent AS (
 INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before,payment_sandbox,paid_at)
 VALUES($1,'paid',10000,now(),now()+interval '15 minutes',true,now()) RETURNING id,paid_at
 ), part AS (
 INSERT INTO brand_orders(order_id,brand_id,created_at) SELECT id,$2,now() FROM parent RETURNING order_id
 ), item AS (
 INSERT INTO order_items(order_id,product_variant_id,product_id,brand_id,product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 SELECT order_id,1,1,$2,'Рубашка','Голубой','S',1,10000,10000 FROM part
 )
 INSERT INTO payment_attempts(id,order_id,amount_kopecks,provider_id,status,return_url,provider_captured_at)
 SELECT $3,id,10000,$4,'succeeded','fixture',paid_at FROM parent`, owner, brand, fmt.Sprintf("%032d", i), fmt.Sprintf("crm-qa-%d", i))
		if err != nil {
			return err
		}
	}
	// The second capture is refunded before the initial poll. No delivery
	// or preview should be created for it, even on a repeated scan.
	if _, err := db.ExecContext(ctx, `
 INSERT INTO payment_refunds(id,payment_id,amount_kopecks,provider_id,status)
 SELECT 'qa-refund',id,10000,'qa-return','succeeded' FROM payment_attempts WHERE provider_id='crm-qa-2'`); err != nil {
		return err
	}
	reader, err := testsupport.CRMFactProjection(ctx, db)
	if err != nil {
		return err
	}
	defer reader.Close()
	q := postgresql.CRMExportQueue{DB: reader, Environment: env, Brands: []int64{brand}}
	if err = q.Reconcile(ctx, brand); err != nil {
		return err
	}
	lease, err := q.Claim(ctx, brand)
	if err != nil {
		return err
	}
	if err = q.Preview(ctx, brand, lease); err != nil {
		return err
	}
	worker := postgresql.SimulatorWorker{Queue: &q, CRM: service}
	return worker.Once(ctx, brand)
}
