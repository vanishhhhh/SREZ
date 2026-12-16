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
	"net/url"
	"os"
	process "os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

// Exercise the real stop/revoke/create path with a second synthetic domain.
// The replacement must neither inherit the old preview nor see its history.
func TestPostgresCRMNewDestination(t *testing.T) {
	qaLocalDatabase(t)
	f, q := seedExportFacts(t, 1)
	ctx, db, brand, owner := f.ctx, f.db, f.brands[0], f.owners[0]
	pvmCheck(t, q.Reconcile(ctx, brand))
	job, err := q.Claim(ctx, brand)
	pvmCheck(t, err)
	pvmCheck(t, q.Preview(ctx, brand, job))
	var conn int64
	pvmCheck(t, db.Get(&conn, "SELECT connection_id FROM crm_bitrix24_settings WHERE brand_id=$1", brand))
	original, err := f.crm.Get(ctx, owner, brand, conn)
	pvmCheck(t, err)
	exec(t, db, "UPDATE crm_export_routes SET stopped_at=now() WHERE brand_id=$1", brand)
	_, err = f.crm.Disconnect(ctx, owner, brand, conn, true)
	pvmCheck(t, err)
	exec(t, db, "UPDATE crm_portal_verification_limits SET available_at=now() WHERE brand_id=$1", brand)
	registry, err := integration.NewRegistry(&fixturePortal{})
	pvmCheck(t, err)
	keys, err := integration.ParseCredentialKeys("current", "current:"+base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32)))
	pvmCheck(t, err)
	registration := usecase.NewCRM(postgresql.NewCRM(db), registry, keys, []int64{brand})
	registration.ConfigureSync(postgresql.NewCRMQueue(db), true)
	registration.ConfigureBitrix24([]int64{brand})
	next, err := registration.Create(ctx, owner, brand, integration.Bitrix24, original.Settings, integration.Secret(crmToken+"-other"))
	pvmCheck(t, err)
	if original.Account == next.Account {
		t.Fatal("expected a different portal")
	}
	exec(t, db, `INSERT INTO crm_export_routes(environment,brand_id,account_id,simulator_work_stage)
 VALUES('local',$1,$2,'C7:PREPARATION')`, brand, next.Account)
	pvmCheck(t, q.Reconcile(ctx, brand))
	worker := postgresql.SimulatorWorker{Queue: &q, CRM: f.crm}
	if !errors.Is(worker.Once(ctx, brand), sql.ErrNoRows) || count(t, db, "crm_order_exports") != 1 {
		t.Fatal("old delivery became claimable on new portal")
	}
	f.crm.SimulationEnvironment = "local"
	detail, err := f.crm.Get(ctx, owner, brand, next.ID)
	pvmCheck(t, err)
	var intact bool
	pvmCheck(t, db.Get(&intact, `SELECT e.account_id=$2 AND d.state='pending' AND d.attempts=0 AND d.deal_id IS NULL
 FROM crm_order_exports e JOIN crm_simulated_deliveries d ON d.export_id=e.id WHERE e.id=$1`, job.ID, original.Account))
	if !intact || len(detail.Simulations) != 0 {
		t.Fatal("new portal received the old portal's history")
	}
}

// Change eligibility as the intent is committed, after the last read by
// the worker. The request gate must run before add reaches the portal.
func TestPostgresCRMBeforeDispatch(t *testing.T) {
	qaLocalDatabase(t)
	for _, test := range []struct{ name, change, reason string }{
		{"refund", "INSERT INTO payment_refunds(payment_id,status,amount_kopecks,provider_id) SELECT id::text,'succeeded',99,'refund' FROM facts", "refund"},
		{"disable", "UPDATE crm_connections SET state='disabled' WHERE provider='bitrix24'", "ineligible"},
		{"config", "UPDATE crm_connections SET config_generation=config_generation+1 WHERE provider='bitrix24'", "connection_changed"},
		{"stop_route", "UPDATE crm_export_routes SET stopped_at=now()", "ineligible"},
	} {
		t.Run(test.name, func(t *testing.T) {
			portal := bitrix24.QAPortal()
			var creates atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, ".add") {
					creates.Add(1)
				}
				portal.ServeHTTP(w, r)
			}))
			defer server.Close()
			t.Setenv("CRM_QA_PORT", strconv.Itoa(server.Listener.Addr().(*net.TCPAddr).Port))
			f, q := seedExportFacts(t, 1)
			brand := f.brands[0]
			pvmCheck(t, q.Reconcile(f.ctx, brand))
			job, err := q.Claim(f.ctx, brand)
			pvmCheck(t, err)
			pvmCheck(t, q.Preview(f.ctx, brand, job))
			exec(t, f.db, `CREATE FUNCTION change_during_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN `+test.change+`; RETURN NEW; END $$;
 CREATE TRIGGER change_after_intent AFTER UPDATE OF phase ON crm_simulated_deliveries
 FOR EACH ROW WHEN (NEW.phase='creating') EXECUTE FUNCTION change_during_dispatch()`)
			worker := postgresql.SimulatorWorker{Queue: &q, CRM: f.crm}
			pvmCheck(t, worker.Once(f.ctx, brand))
			var reviewed bool
			pvmCheck(t, f.db.Get(&reviewed, `SELECT state='review' AND phase='creating' AND reason=$2
 AND deal_id IS NULL AND lease_until IS NULL FROM crm_simulated_deliveries WHERE export_id=$1`, job.ID, test.reason))
			if !reviewed || creates.Load() != 0 {
				t.Fatal("expected review without a create request")
			}
		})
	}
}

// Stop a full application after the portal committed a mutation, before
// the response reached SREZ. Neither PostgreSQL nor the portal restarts.
func TestPostgresCRMApplicationRestart(t *testing.T) {
	dsn := qaLocalDatabase(t)
	binary := filepath.Join(t.TempDir(), "crm.exe")
	build := process.CommandContext(t.Context(), "go", "build", "-tags", "crmqa", "-o", binary, "../../../cmd/app")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	for _, scenario := range []struct {
		name, method, change string
	}{
		{"after_create", "add", ""},
		{"after_rows", "productrow.replace", ""},
		{"after_stage", "update", ""},
		{"response_timeout", "add", "timeout"},
		{"refund_after_create", "add", "refund"},
		{"refund_after_rows", "productrow.replace", "refund"},
		{"revoke_after_create", "add", "revoke"},
		{"rotate_after_create", "add", "rotate"},
		{"settings_after_rows", "productrow.replace", "settings"},
		{"refund_during_handoff", "update", "refund"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			f, q := seedExportFacts(t, 1)
			brand := f.brands[0]
			pvmCheck(t, q.Reconcile(f.ctx, brand))
			job, err := q.Claim(f.ctx, brand)
			pvmCheck(t, err)
			pvmCheck(t, q.Preview(f.ctx, brand, job))
			var schema string
			pvmCheck(t, f.db.Get(&schema, "SELECT current_schema()"))
			if !strings.HasPrefix(schema, "catalog_test_") {
				t.Fatal("requires a fresh test schema")
			}
			query := dsn.Query()
			query.Set("search_path", schema+",public")
			dsn.RawQuery = query.Encode()

			portal := bitrix24.QAPortal()
			hit := make(chan struct{})
			resume := make(chan struct{})
			unblock := sync.OnceFunc(func() { close(resume) })
			methods := []string{"add", "productrow.replace", "update"}
			var writes [3]atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				rec := httptest.NewRecorder()
				portal.ServeHTTP(rec, r)
				for j, method := range methods {
					if !strings.HasSuffix(r.URL.Path, "."+method) {
						continue
					}
					if writes[j].Add(1) == 1 && method == scenario.method && rec.Code == http.StatusOK {
						close(hit)
						select {
						case <-r.Context().Done():
							return
						case <-resume:
						}
					}
				}
				w.WriteHeader(rec.Code)
				_, _ = w.Write(rec.Body.Bytes())
			}))
			defer server.Close()
			defer unblock()
			port := strconv.Itoa(server.Listener.Addr().(*net.TCPAddr).Port)
			start := func() func() { return startCRMApp(t, binary, dsn.String(), brand, port) }
			// Start both consumers before releasing the first delivery. Neither
			// process can rely on a local mutex or on its own portal state.
			compete := scenario.name == "after_create"
			if compete {
				exec(t, f.db, "UPDATE crm_simulated_deliveries SET next_at=now()+interval '1 hour' WHERE export_id=$1", job.ID)
			}
			stop := start()
			defer stop()
			if compete {
				stopSecond := start()
				defer stopSecond()
				stopFirst := stop
				stop = func() { stopFirst(); stopSecond() }
				exec(t, f.db, "UPDATE crm_simulated_deliveries SET next_at=now() WHERE export_id=$1", job.ID)
			}
			select {
			case <-hit:
			case <-time.After(15 * time.Second):
				t.Fatal("no successful portal mutation")
			}
			const current = ` FROM crm_simulated_deliveries d JOIN crm_order_exports e ON d.export_id=e.id WHERE e.brand_id=$1`
			wait := func(state string) {
				t.Helper()
				var got string
				for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); {
					pvmCheck(t, f.db.Get(&got, "SELECT d.state"+current, brand))
					if got == state {
						return
					}
					time.Sleep(100 * time.Millisecond)
				}
				t.Fatalf("got %s, expected %s", got, state)
			}
			switch scenario.change {
			case "":
				wait("running")
			case "timeout":
				wait("retry")
			default:
				var conn int64
				pvmCheck(t, f.db.Get(&conn, "SELECT connection_id FROM crm_bitrix24_settings WHERE brand_id=$1", brand))
				switch scenario.change {
				case "refund":
					exec(t, f.db, "INSERT INTO payment_refunds(payment_id,status,amount_kopecks,provider_id) SELECT id::text,'succeeded',99,'refund' FROM facts")
				case "revoke":
					_, err := f.crm.Disconnect(t.Context(), f.owners[0], brand, conn, true)
					pvmCheck(t, err)
				case "rotate":
					exec(t, f.db, "UPDATE crm_portal_verification_limits SET available_at=now() WHERE brand_id=$1", brand)
					_, err := f.crm.ReplaceCredentials(t.Context(), f.owners[0], brand, conn, integration.Secret("https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_2/"))
					pvmCheck(t, err)
				case "settings":
					exec(t, f.db, "UPDATE crm_bitrix24_settings SET responsible_id=55 WHERE brand_id=$1", brand)
				}
				unblock()
				wait("review")
				reached := true
				for j, method := range methods {
					if reached && writes[j].Load() != 1 || !reached && writes[j].Load() != 0 {
						t.Fatalf("unexpected %s count %d", method, writes[j].Load())
					}
					if method == scenario.method {
						reached = false
					}
				}
				var retained bool
				var reason string
				pvmCheck(t, f.db.QueryRow("SELECT d.deal_id=1 AND d.lease_until IS NULL,d.reason"+current, brand).Scan(&retained, &reason))
				if !retained || (scenario.change == "refund") != (reason == "refund") {
					t.Fatalf("unexpected review status: retained=%v, reason=%q", retained, reason)
				}
				return
			}
			stop()
			var recorded bool
			pvmCheck(t, f.db.Get(&recorded, `SELECT d.phase=$2 AND (d.deal_id IS NULL)=($2='creating') AND d.attempts=1`+current,
				brand, map[string]string{"add": "creating", "productrow.replace": "writing", "update": "moving"}[scenario.method]))
			if !recorded {
				t.Fatal("missing durable checkpoint")
			}

			// Both processes must be healthy before making this exact job claimable.
			exec(t, f.db, `UPDATE crm_simulated_deliveries SET next_at=now()+interval '1 hour'
 WHERE export_id IN (SELECT id FROM crm_order_exports WHERE brand_id=$1)`, brand)
			defer start()()
			defer start()()
			exec(t, f.db, `UPDATE crm_simulated_deliveries SET lease_until=CASE WHEN state='running' THEN now()-interval '1 second' END,next_at=now()
 WHERE export_id IN (SELECT id FROM crm_order_exports WHERE brand_id=$1)`, brand)
			wait("done")
			var ok bool
			pvmCheck(t, f.db.Get(&ok, "SELECT d.attempts=2 AND d.deal_id=1 AND d.reason='verified' AND d.lease_until IS NULL"+current, brand))
			if !ok {
				t.Fatal("expected exactly one recovery and original deal ID")
			}
			for i, method := range methods {
				if writes[i].Load() != 1 {
					t.Fatalf("%s called %d times", method, writes[i].Load())
				}
			}
		})
	}
}

func qaLocalDatabase(t *testing.T) *url.URL {
	t.Helper()
	raw := os.Getenv("TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("requires disposable postgres")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "postgres" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.Query().Get("host") != "" {
		t.Fatal("CRM process tests require a disposable loopback database")
	}
	return u
}

func startCRMApp(t *testing.T, binary, dsn string, id int64, port string) func() {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	pvmCheck(t, err)
	addr := listener.Addr().String()
	pvmCheck(t, listener.Close())
	key := func(b byte) string { return base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{b}, 32)) }
	brand := strconv.FormatInt(id, 10)
	cmd := process.CommandContext(t.Context(), binary)
	cmd.Env = []string{
		"SystemRoot=" + os.Getenv("SystemRoot"), "GIN_MODE=release", "HTTP_ADDR=" + addr, "DATABASE_URL=" + dsn,
		"SREZ_AUTH_LOCAL_HTTP=true", "SREZ_PUBLIC_ORIGIN=http://localhost:5176",
		"SREZ_JWT_ISSUER=test", "SREZ_JWT_AUDIENCE=test",
		"SREZ_JWT_KEY=" + key(1), "SREZ_CSRF_KEY=" + key(2), "SREZ_WISHLIST_KEY=" + key(3),
		"SREZ_CRM_KEYS=current:" + key(9), "SREZ_CRM_ACTIVE_KEY_ID=current", "SREZ_CRM_ENABLED=true",
		"SREZ_CRM_PILOT_BRANDS=" + brand, "SREZ_BITRIX24_PILOT_BRANDS=" + brand,
		"SREZ_BITRIX24_ENABLED=true", "SREZ_BITRIX24_CONNECTIONS_ENABLED=true",
		"SREZ_BITRIX24_SIMULATOR=true", "SREZ_BITRIX24_SIMULATE_DEALS=true",
		"SREZ_BITRIX24_EXPORT_QUEUE_ENABLED=true", "SREZ_BITRIX24_EXPORT_ENV=local", "CRM_QA_PORT=" + port,
	}
	cmd.Stderr = os.Stderr
	pvmCheck(t, cmd.Start())
	stop := sync.OnceFunc(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	t.Cleanup(stop)
	client := http.Client{Timeout: time.Second, Transport: &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); {
		res, err := client.Get("http://" + addr + "/health")
		if err == nil {
			res.Body.Close()
			if res.StatusCode == 200 {
				return stop
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("cmd/app did not reach /health")
	return stop
}
