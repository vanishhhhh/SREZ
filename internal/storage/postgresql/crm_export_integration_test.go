package postgresql_test

import (
	"database/sql"
	"errors"
	"testing"

	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func openSimulatorRoute(t *testing.T, f crmFixture, index int) usecase.CRMConnection {
	t.Helper()
	brand := f.brands[index]
	id := int64(7)
	conn, err := f.crm.Create(f.ctx, f.owners[index], brand, integration.Bitrix24, usecase.CRMSettings{
		Portal: &integration.PortalSettings{Category: &id, Stage: "C7:NEW", KeyField: "UF_CRM_SREZ", Responsible: 42}},
		integration.Secret("https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_1/"))
	pvmCheck(t, err)
	exec(t, f.db, `INSERT INTO crm_export_routes(environment,brand_id,account_id,simulator_work_stage)
 VALUES('local',$1,$2,'C7:PREPARATION')`, brand, conn.Account)
	return conn
}

func seedExportFacts(t *testing.T, connected int) (crmFixture, postgresql.CRMExportQueue) {
	t.Helper()
	f := newCRMFixture(t, crmProvider{}, bitrix24.NewSimulator())
	db := f.db
	a, b := f.brands[0], f.brands[1]
	q := postgresql.CRMExportQueue{DB: db, Environment: "local", Brands: []int64{a, b}}
	f.crm.ConfigureBitrix24(q.Brands)
	var parent int64
	pvmCheck(t, db.Get(&parent, `INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before)
 VALUES($1,'unpaid',10000,now(),now()+interval '15 minutes') RETURNING id`, f.owners[0]))
	for n, brand := range f.brands {
		if n < connected {
			openSimulatorRoute(t, f, n)
		}
		exec(t, db, `INSERT INTO brand_orders(order_id,brand_id,created_at) VALUES($1,$2,now())`, parent, brand)
	}
	// Only in the disposable test schema: simulate future non-sandbox payment facts.
	// The real tables and their constraints remain intact behind the views.
	exec(t, db, `ALTER TABLE orders RENAME TO sandbox_orders;
 ALTER TABLE payment_attempts RENAME TO sandbox_attempts;
 ALTER TABLE order_items RENAME TO sandbox_items;
 ALTER TABLE payment_refunds RENAME TO sandbox_refunds;
 CREATE TABLE payment_refunds AS SELECT * FROM sandbox_refunds WITH NO DATA;
 CREATE TABLE facts AS SELECT id,user_id,cancel_before,'paid'::text status,300098::bigint total_kopecks,
 (SELECT max(started_at) FROM crm_export_routes) paid_at,false is_demo,false payment_sandbox,
 false test,'succeeded'::text capture FROM sandbox_orders;
 CREATE VIEW orders AS SELECT * FROM facts;
 CREATE VIEW payment_attempts AS SELECT id::text id,id order_id,capture status,test,'ref' provider_id,
 'RUB' currency,total_kopecks amount_kopecks,paid_at provider_captured_at FROM facts;
 CREATE TABLE order_items AS SELECT * FROM sandbox_items WITH NO DATA;`)
	exec(t, db, `INSERT INTO order_items(id,order_id,brand_id,product_name,color,size,quantity,subtotal_kopecks,discount_kopecks)
 VALUES(11,$1,$2,'A','red','S',3,300000,1),(12,$1,$3,'B','blue','L',1,110,11)`, parent, a, b)
	return f, q
}

func TestPostgresCRMExport(t *testing.T) {
	f, q := seedExportFacts(t, 2)
	db, ctx := f.db, f.ctx
	a, b := f.brands[0], f.brands[1]
	check := func(err error) {
		t.Helper()
		pvmCheck(t, err)
	}
	exec(t, db, "INSERT INTO brand_fulfillments(brand_order_id,state,version,synthetic) SELECT id,'cancelled',1,false FROM brand_orders WHERE brand_id=$1", a)
	check(q.Reconcile(ctx, a))
	if count(t, db, "crm_order_exports") != 0 {
		t.Fatal("cancelled")
	}
	exec(t, db, "DELETE FROM brand_fulfillments WHERE brand_order_id IN (SELECT id FROM brand_orders WHERE brand_id=$1)", a)
	for _, change := range []string{"test=true", "is_demo=true", "payment_sandbox=true,test=true", "capture='late_succeeded'", "status='unpaid'", "paid_at=now()-interval '1 day'"} {
		exec(t, db, "UPDATE facts SET "+change)
		check(q.Reconcile(ctx, a))
		if count(t, db, "crm_order_exports") != 0 {
			t.Fatal(change)
		}
		exec(t, db, `UPDATE facts SET test=false,is_demo=false,payment_sandbox=false,capture='succeeded',status='paid',
 paid_at=(SELECT started_at FROM crm_export_routes WHERE brand_id=$1)`, a)
	}
	exec(t, db, "UPDATE facts SET status='unpaid'")
	tx, err := db.Begin()
	check(err)
	_, err = tx.Exec("UPDATE facts SET status='paid'")
	check(err)
	check(q.Reconcile(ctx, a))
	check(tx.Rollback())
	check(q.Reconcile(ctx, a))
	if count(t, db, "crm_order_exports") != 0 {
		t.Fatal("uncommitted capture")
	}
	exec(t, db, "UPDATE facts SET status='paid'")
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() { results <- q.Reconcile(ctx, a) }()
	}
	check(<-results)
	check(<-results)
	leases := make(chan postgresql.ExportLease, 2)
	for i := 0; i < 2; i++ {
		go func() { l, e := q.Claim(ctx, a); leases <- l; results <- e }()
	}
	e1, e2 := <-results, <-results
	if e1 != nil {
		e1, e2 = e2, e1
	}
	check(e1)
	if !errors.Is(e2, sql.ErrNoRows) {
		t.Fatal(e2)
	}
	old, other := <-leases, <-leases
	if old.ID == 0 {
		old = other
	}
	exec(t, db, "UPDATE crm_order_exports SET lease_until=now()-interval '1 second'")
	fresh, err := q.Claim(ctx, a)
	check(err)
	if !errors.Is(q.Preview(ctx, a, old), sql.ErrNoRows) {
		t.Fatal("expired lease")
	}
	check(q.Preview(ctx, a, fresh))
	check(q.Reconcile(ctx, a))
	exec(t, db, "UPDATE facts SET paid_at=(SELECT max(started_at) FROM crm_export_routes)")
	exec(t, db, "UPDATE crm_connections SET state='disabled' WHERE brand_id=$1", b)
	check(q.Reconcile(ctx, b))
	if count(t, db, "crm_order_exports") != 1 {
		t.Fatal("disabled or duplicate")
	}
	exec(t, db, "UPDATE crm_connections SET state='active' WHERE brand_id=$1", b)
	check(q.Reconcile(ctx, b))
	l, err := q.Claim(ctx, b)
	check(err)
	check(q.Preview(ctx, b, l))
	var ok bool
	check(db.Get(&ok, `SELECT count(*)=2 AND bool_and(state='preview' AND deal_id IS NULL
 AND (preview->>'brandOrderId')::bigint=brand_order_id AND (preview->>'brandId')::bigint=brand_id
 AND jsonb_array_length(preview->'items')=1 AND CASE WHEN brand_id=$1 THEN
 preview @> '{"totalKopecks":299999,"items":[{"id":11,"quantity":3,"discountKopecks":1,"rows":[[2,100000],[1,99999]]}]}'
 ELSE preview @> '{"totalKopecks":99,"items":[{"id":12,"quantity":1,"discountKopecks":11,"rows":[[1,99]]}]}' END)
 FROM crm_order_exports`, a))
	if !ok || count(t, db, "crm_export_attempts") != 3 {
		t.Fatal("invalid previews")
	}

	worker := postgresql.SimulatorWorker{Queue: &q, CRM: f.crm}
	check(worker.Once(ctx, a))
	check(db.Get(&ok, "SELECT d.state='done' AND d.deal_id=1 AND d.phase='moving' FROM crm_simulated_deliveries d JOIN crm_order_exports e ON e.id=d.export_id WHERE e.brand_id=$1", a))
	if !ok || count(t, db, "crm_simulated_deliveries") != 2 {
		t.Fatal("simulation failed")
	}
	f.crm.SimulationEnvironment = "local"
	var conn int64
	check(db.Get(&conn, "SELECT connection_id FROM crm_bitrix24_settings WHERE brand_id=$1", a))
	detail, e := f.crm.Get(ctx, f.owners[0], a, conn)
	check(e)
	if len(detail.Simulations) != 1 || detail.Simulations[0].State != "done" {
		t.Fatal("missing studio result")
	}
	if foreign, err := f.crm.Get(ctx, f.owners[1], a, conn); !errors.Is(err, usecase.ErrResourceHidden) || len(foreign.Simulations) != 0 {
		t.Fatal("foreign owner got delivery status")
	}
	if foreign, err := f.crm.Get(ctx, f.owners[1], b, conn); !errors.Is(err, usecase.ErrResourceHidden) || len(foreign.Simulations) != 0 {
		t.Fatal("foreign connection resolved in second brand")
	}
	f.crm.SimulationEnvironment = "another"
	isolated, err := f.crm.Get(ctx, f.owners[0], a, conn)
	check(err)
	if len(isolated.Simulations) != 0 {
		t.Fatal("simulation crossed environments")
	}
	f.crm.SimulationEnvironment = "local"
	if !errors.Is(worker.Once(ctx, a), sql.ErrNoRows) {
		t.Fatal("replayed delivery")
	}
	// The second brand has a pending delivery; disabling the pilot cannot consume it.
	second := l
	f.crm.ConfigureBitrix24(nil)
	if !errors.Is(worker.Once(ctx, b), sql.ErrNoRows) {
		t.Fatal("disabled pilot dispatched a simulated write")
	}
	check(db.Get(&ok, "SELECT state='pending' AND deal_id IS NULL AND attempts=0 FROM crm_simulated_deliveries WHERE export_id=$1", second.ID))
	if !ok {
		t.Fatal("disabled pilot consumed a delivery")
	}
	f.crm.ConfigureBitrix24(q.Brands)
	check(worker.Once(ctx, b))
	check(db.Get(&ok, `SELECT count(*)=2 AND count(DISTINCT d.deal_id)=2
 AND count(DISTINCT e.preview->>'key')=2 AND bool_and(d.state='done')
 FROM crm_simulated_deliveries d JOIN crm_order_exports e ON e.id=d.export_id`))
	if !ok {
		t.Fatal("separately enabled brands did not produce two verified deliveries with distinct external keys")
	}
}

func TestPostgresCRMRefundBeforePreview(t *testing.T) {
	f, q := seedExportFacts(t, 2)
	db, ctx, b := f.db, f.ctx, f.brands[1]
	pvmCheck(t, q.Reconcile(ctx, b))
	l, err := q.Claim(ctx, b)
	pvmCheck(t, err)
	exec(t, db, "INSERT INTO payment_refunds(payment_id,status,amount_kopecks,provider_id) SELECT id::text,'succeeded',99,'refund' FROM facts")
	pvmCheck(t, q.Preview(ctx, b, l))
	var ok bool
	pvmCheck(t, db.Get(&ok, "SELECT state='review' AND reconciliation_result='refund' AND preview IS NULL FROM crm_order_exports WHERE brand_id=$1", b))
	if !ok || count(t, db, "crm_simulated_deliveries") != 0 {
		t.Fatal("refunded payment generated preview")
	}
	// Brand A sees the same parent refund before its very first scan.
	a := f.brands[0]
	pvmCheck(t, q.Reconcile(ctx, a))
	pvmCheck(t, q.Reconcile(ctx, a))
	if _, err := q.Claim(ctx, a); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("early refund became claimable", err)
	}
	pvmCheck(t, db.Get(&ok, `SELECT state='review' AND reconciliation_result='refund'
 AND preview IS NULL AND attempts=0 FROM crm_order_exports WHERE brand_id=$1`, a))
	if !ok || count(t, db, "crm_order_exports") != 2 || count(t, db, "crm_simulated_deliveries") != 0 {
		t.Fatal("early refund lost, duplicated, or delivered")
	}
}

// The same owner imports a MoySklad draft while a two-brand purchase
// is delivered only for the brand with an actual portal connection.
func TestPostgresCRMConcurrentProviders(t *testing.T) {
	f, q := seedExportFacts(t, 1)
	db, ctx, a, b := f.db, f.ctx, f.brands[0], f.brands[1]
	exec(t, db, `UPDATE brands SET status='active',description='Local CRM fixture',
 logo_url='https://example.test/fixture.png' WHERE id=$1`, a)
	store := postgresql.NewCRMImports(db)
	f.crm.ConfigureImport(store)
	f.crm.ConfigureSync(postgresql.NewCRMQueue(db), true)
	scope := seedImportSnapshot(t, f, 0, f.create(t, 0), "parallel-catalog-import", false)
	session := pickImport(t, f, scope, usecase.ImportChoice{Item: 2})
	enqueueImport(t, f, scope, session)
	pvmCheck(t, q.Reconcile(ctx, b))
	pvmCheck(t, q.Reconcile(ctx, a))
	lease, err := q.Claim(ctx, a)
	pvmCheck(t, err)
	pvmCheck(t, q.Preview(ctx, a, lease))
	worker := postgresql.SimulatorWorker{Queue: &q, CRM: f.crm}
	done := make(chan error, 1)
	go func() { done <- worker.Once(ctx, a) }()
	processed, importErr := store.Process(ctx, []int64{a})
	pvmCheck(t, <-done)
	pvmCheck(t, importErr)
	result, err := f.crm.ImportSession(ctx, scope, session.ID)
	pvmCheck(t, err)
	if !processed || result.Job == nil || result.Job.State != "completed" || result.Job.Done != 1 ||
		result.Job.Results[0].State != "created" || count(t, db, "products") != 1 {
		t.Fatal("MoySklad import did not produce one draft")
	}
	var ok bool
	pvmCheck(t, db.Get(&ok, `SELECT e.brand_id=$1 AND d.state='done' AND d.deal_id=1
 AND e.preview->>'totalKopecks'='299999' AND jsonb_array_length(e.preview->'items')=1
 AND e.preview->'items'->0->>'id'='11'
 AND EXISTS (SELECT FROM products WHERE brand_id=$1 AND status='draft')
 FROM crm_order_exports e JOIN crm_simulated_deliveries d ON e.id=d.export_id`, a))
	if !ok || count(t, db, "crm_order_exports") != 1 || !errors.Is(worker.Once(ctx, b), sql.ErrNoRows) {
		t.Fatal("provider or brand boundary violated")
	}
}
