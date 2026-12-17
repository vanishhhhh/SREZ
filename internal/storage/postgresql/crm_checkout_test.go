//go:build crmqa

package postgresql_test

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/testsupport"
	"srez/internal/usecase"
)

func TestPostgresCRMCheckoutDuringPortalOutage(t *testing.T) {
	qaLocalDatabase(t)
	ctx := t.Context()
	buyer := newPVMFixture(t, true)
	db, brand := buyer.db, buyer.brand
	var offline atomic.Bool
	var unavailable, created atomic.Int32
	portal := bitrix24.QAPortal()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if offline.Load() {
			unavailable.Add(1)
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if strings.HasSuffix(r.URL.Path, ".add") {
			created.Add(1)
		}
		portal.ServeHTTP(w, r)
	}))
	defer server.Close()
	t.Setenv("CRM_QA_PORT", strconv.Itoa(server.Listener.Addr().(*net.TCPAddr).Port))
	adapter := bitrix24.NewSimulator()
	registry, err := integration.NewRegistry(adapter)
	pvmCheck(t, err)
	keys, err := integration.ParseCredentialKeys("current", "current:"+base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32)))
	pvmCheck(t, err)
	crm := usecase.NewCRM(postgresql.NewCRM(db), registry, keys, []int64{brand})
	crm.ConfigureBitrix24([]int64{brand})
	crm.SimulationEnvironment = "local"
	f := crmFixture{ctx: ctx, db: db, crm: crm, owners: [2]int64{buyer.owner}, brands: [2]int64{brand}}
	conn := openSimulatorRoute(t, f, 0)
	offline.Store(true)
	// Confirm the provider is down before checkout. It remains down until
	// the committed payment is shown as retrying in the owner's workspace.
	secret := integration.Secret("https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_1/")
	if _, err = adapter.Discover(ctx, secret); err == nil || unavailable.Load() != 1 {
		t.Fatal("outage was not injected")
	}
	cart := usecase.NewShopping(postgresql.NewShopping(db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(db))
	repository := postgresql.NewPayments(db)
	_, err = cart.ChangeCart(ctx, buyer.owner, buyer.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, buyer.owner)
	pvmCheck(t, err)
	a, err := repository.Begin(ctx, buyer.owner, order.ID(), strings.Repeat("a", 32), "return")
	pvmCheck(t, err)
	event := payments.ProviderPayment{ID: "crm-qa-checkout", CapturedAt: a.Created, Amount: a.Amount, Status: "succeeded"}
	pvmCheck(t, repository.Apply(ctx, a, event))
	pvmCheck(t, repository.Apply(ctx, a, event))
	paid, err := orders.Get(ctx, buyer.owner, order.ID())
	pvmCheck(t, err)
	if paid.Status() != "paid" || unavailable.Load() != 1 {
		t.Fatal("checkout failed or accessed CRM")
	}
	ordinary := postgresql.CRMExportQueue{DB: db, Environment: "local", Brands: []int64{brand}}
	pvmCheck(t, ordinary.Reconcile(ctx, brand))
	if count(t, db, "crm_order_exports") != 0 {
		t.Fatal("sandbox capture leaked into queue")
	}

	// Project only this synthetic capture, keeping the real order, settlement
	// timestamps, reservation, amount, brand order, refund checks and snapshots.
	reader, err := testsupport.CRMFactProjection(ctx, db)
	pvmCheck(t, err)
	defer reader.Close()
	q := ordinary
	q.DB = reader
	pvmCheck(t, q.Reconcile(ctx, brand))
	lease, err := q.Claim(ctx, brand)
	pvmCheck(t, err)
	pvmCheck(t, q.Preview(ctx, brand, lease))
	worker := postgresql.SimulatorWorker{Queue: &q, CRM: crm}
	pvmCheck(t, worker.Once(ctx, brand))
	var part int64
	pvmCheck(t, db.Get(&part, `SELECT bo.id FROM brand_orders bo
 JOIN crm_order_exports e ON (e.brand_id,e.brand_order_id)=(bo.brand_id,bo.id)
 JOIN crm_simulated_deliveries d ON d.export_id=e.id
 JOIN orders o ON o.id=bo.order_id
 WHERE bo.order_id=$1 AND bo.brand_id=$2 AND o.status='paid' AND o.is_demo AND o.payment_sandbox
 AND (e.preview->>'totalKopecks')::bigint=o.total_kopecks
 AND d.state='retry' AND d.attempts=1 AND d.next_at>now() AND d.deal_id IS NULL`, order.ID(), brand))
	checkOwner := func(state string) {
		t.Helper()
		detail, err := crm.Get(ctx, buyer.owner, brand, conn.ID)
		pvmCheck(t, err)
		if len(detail.Simulations) != 1 || detail.Simulations[0].Order != part || detail.Simulations[0].State != state {
			t.Fatalf("expected %s on original brand order, got %+v", state, detail.Simulations)
		}
	}
	checkOwner("retry")
	if unavailable.Load() != 2 || created.Load() != 0 || !errors.Is(worker.Once(ctx, brand), sql.ErrNoRows) {
		t.Fatal("unbounded retry")
	}
	offline.Store(false)
	exec(t, db, "UPDATE crm_simulated_deliveries SET next_at=now() WHERE export_id=$1", lease.ID)
	pvmCheck(t, worker.Once(ctx, brand))
	pvmCheck(t, q.Reconcile(ctx, brand))
	checkOwner("done")
	if created.Load() != 1 || count(t, db, "crm_order_exports") != 1 || !errors.Is(worker.Once(ctx, brand), sql.ErrNoRows) {
		t.Fatal("duplicate deal after recovery")
	}
}
