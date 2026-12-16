package postgresql_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"srez/internal/config"
	"srez/internal/handler"
	"srez/internal/integration"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

type crmSyncFixture struct {
	crmProvider
	read func(context.Context, integration.ConnectionConfig, integration.Credentials) (integration.Snapshot, error)
}

func (f crmSyncFixture) ReadCatalog(ctx context.Context, cfg integration.ConnectionConfig, secret integration.Credentials) (integration.Snapshot, error) {
	return f.read(ctx, cfg, secret)
}

func snapshotFixture(cfg integration.ConnectionConfig) integration.Snapshot {
	now := time.Now().UTC()
	price := integration.Price{State: integration.PriceObserved, Origin: integration.ProductPrice, Money: &integration.Money{MinorUnits: 649900, Currency: integration.RUB}}
	p := integration.Product{ID: "crm-product", Name: "Льняная рубашка", SKU: "LINEN-01", UpdatedAt: now, ObservedAt: now, Price: price}
	o := integration.Offer{ID: "crm-variant", ParentID: p.ID, Kind: integration.Variant, Name: "Бежевая, M", Color: "Бежевый", Size: "M",
		UpdatedAt: now, ObservedAt: now, Price: price, Attributes: []integration.Attribute{{ID: "attr-size", Name: "Размер", Value: "M"}}}
	qty := integration.Decimal("7.5")
	stock := integration.StockObservation{OfferID: o.ID, OfferKind: o.Kind, StoreID: cfg.Stores[0], Kind: integration.FreeStock,
		Quantity: &qty, State: integration.StockObserved, ObservedAt: now}
	pagination := integration.Pagination{Limit: 1, Total: 1}
	return integration.Snapshot{AdapterVersion: integration.MoySkladVersion, Identity: integration.ConnectionIdentity{
		Provider: "moysklad", Account: cfg.ExpectedAccount, Stores: cfg.Stores,
		StoreNames: map[integration.ExternalID]string{cfg.Stores[0]: "Основной склад"},
	},
		PriceType: cfg.PriceType, CurrencyID: cfg.CurrencyID, StartedAt: now, FinishedAt: now,
		Products: []integration.Page[integration.Product]{{Pagination: pagination, Rows: []integration.Product{p}}},
		Offers:   []integration.Page[integration.Offer]{{Pagination: pagination, Rows: []integration.Offer{o}}},
		Stock:    []integration.Page[integration.StockObservation]{{Pagination: pagination, Rows: []integration.StockObservation{stock}}},
	}
}

func runCRMWorker(t *testing.T, f crmFixture, store *postgresql.CRMQueue) func() {
	t.Helper()
	ctx, cancel := context.WithCancel(f.ctx)
	f.crm.ConfigureSync(store, true)
	done := make(chan struct{})
	go func() { defer close(done); f.crm.RunWorker(ctx, func() { t.Error("worker infrastructure error") }) }()
	stop := func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("worker did not shut down")
		}
	}
	t.Cleanup(stop)
	return stop
}

func awaitCRMJob(t *testing.T, f crmFixture, store *postgresql.CRMQueue, job usecase.CRMJob, state string) usecase.CRMJob {
	t.Helper()
	ctx, cancel := context.WithTimeout(f.ctx, 12*time.Second)
	defer cancel()
	for {
		current, err := store.Get(ctx, f.owners[0], job.BrandID, job.ConnectionID, job.ID)
		if err != nil {
			t.Fatalf("read job waiting for %s: %v", state, err)
		}
		if current.State == state {
			return current
		}
		if current.FinishedAt != nil {
			t.Fatalf("job finished in %s, expected %s, diagnostic %s", current.State, state, current.Diagnostic)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestPostgresCRMWorkerSnapshotAPI(t *testing.T) {
	f := newCRMFixture(t, crmSyncFixture{read: func(ctx context.Context, cfg integration.ConnectionConfig, secret integration.Credentials) (integration.Snapshot, error) {
		release, err := integration.OpenRequestGate(ctx, cfg.ExpectedAccount)
		if err != nil {
			return integration.Snapshot{}, err
		}
		defer release(0)
		if secret.BearerToken() != crmToken {
			return integration.Snapshot{}, &integration.Error{Code: integration.InvalidCredentials}
		}
		return snapshotFixture(cfg), nil
	}})
	c := f.create(t, 0)
	foreign := f.create(t, 1)
	store := postgresql.NewCRMQueue(f.db)
	runCRMWorker(t, f, store)
	h := handler.NewWithUsers(nil)
	h.SetCRM(f.crm)
	if err := h.EnableAuth(f.auth, f.tokens, config.Auth{}); err != nil {
		t.Fatal(err)
	}
	call := func(method, path, key string, owner, want int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Authorization", "Bearer "+f.access[owner])
		req.Header.Set("Idempotency-Key", key)
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != want || strings.Contains(res.Body.String(), crmToken) || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s got status=%d want=%d or invalid data/cache controls", method, path, res.Code, want)
		}
		return res.Body.Bytes()
	}
	prefix := fmt.Sprintf("/workspace/brands/%d/crm/connections/%d", c.BrandID, c.ID)
	tables := []string{"products", "orders", "product_variants", "inventory_movements"}
	before := make([]int, len(tables))
	for i, table := range tables {
		before[i] = count(t, f.db, table)
	}
	call(http.MethodPost, prefix+"/jobs", "", 0, 400)
	body := call(http.MethodPost, prefix+"/jobs", "crm-e2e", 0, 202)
	var job usecase.CRMJob
	if err := json.Unmarshal(body, &job); err != nil || job.ID == 0 || strings.Contains(string(body), "fence") {
		t.Fatal("unsafe or empty job response")
	}
	job.BrandID, job.ConnectionID = c.BrandID, c.ID
	awaitCRMJob(t, f, store, job, "succeeded")
	var retry usecase.CRMJob
	if err := json.Unmarshal(call(http.MethodPost, prefix+"/jobs", "crm-e2e", 0, 202), &retry); err != nil || retry.ID != job.ID {
		t.Fatal("replay enqueued a duplicate")
	}
	call(http.MethodPost, prefix+"/jobs", "different-key", 0, 429)
	call(http.MethodGet, prefix+"/jobs", "", 0, 200)
	call(http.MethodGet, fmt.Sprintf("%s/jobs/%d", prefix, job.ID), "", 0, 200)
	var latest struct{ Snapshot usecase.CRMSnapshot }
	if err := json.Unmarshal(call(http.MethodGet, prefix+"/snapshots/latest", "", 0, 200), &latest); err != nil ||
		latest.Snapshot.ProductCount != 1 || latest.Snapshot.OfferCount != 1 || latest.Snapshot.JobID != job.ID {
		t.Fatal("latest snapshot does not match completed job")
	}
	call(http.MethodGet, prefix+"/snapshots", "", 0, 200)
	path := fmt.Sprintf("%s/snapshots/%d/assortment", prefix, latest.Snapshot.ID)
	var page usecase.CRMAssortment
	if err := json.Unmarshal(call(http.MethodGet, path+"?q=LINEN", "", 0, 200), &page); err != nil ||
		len(page.Items) != 1 || len(page.Stock) != 1 || page.Items[0].Size != "M" || page.Items[0].Color != "Бежевый" ||
		page.Items[0].PriceMinor == nil || *page.Items[0].PriceMinor != "649900" || page.Currency != integration.RUB ||
		page.Stock[0].Quantity == nil || *page.Stock[0].Quantity != "7.5" ||
		page.Stock[0].QuantityKind != integration.FreeStock || page.Stock[0].StoreName == nil ||
		*page.Stock[0].StoreName != "Основной склад" {
		t.Fatal("assortment structure or filtering is incorrect")
	}
	// A DB-level change simulates a newly supported quantity kind. The API
	// must return the value stored with the observation, not a SQL literal.
	exec(t, f.db, `ALTER TABLE crm_observations DROP CONSTRAINT crm_observations_quantity_kind_check`)
	exec(t, f.db, `UPDATE crm_observations SET quantity_kind='future_kind' WHERE brand_id=$1 AND connection_id=$2 AND snapshot_id=$3 AND kind='stock'`,
		c.BrandID, c.ID, latest.Snapshot.ID)
	var changed usecase.CRMAssortment
	if err := json.Unmarshal(call(http.MethodGet, path+"?q=LINEN", "", 0, 200), &changed); err != nil ||
		len(changed.Stock) != 1 || changed.Stock[0].QuantityKind != "future_kind" {
		t.Fatal("assortment did not return the stored quantity kind")
	}
	// Previous snapshots have NULL or empty names. Keep the optional API field
	// compatible with both representations while retaining the stock value.
	exec(t, f.db, `UPDATE crm_observations SET name=NULL WHERE brand_id=$1 AND connection_id=$2 AND snapshot_id=$3 AND kind='stock'`,
		c.BrandID, c.ID, latest.Snapshot.ID)
	var legacy usecase.CRMAssortment
	if err := json.Unmarshal(call(http.MethodGet, path+"?q=LINEN", "", 0, 200), &legacy); err != nil ||
		len(legacy.Stock) != 1 || legacy.Stock[0].StoreName != nil {
		t.Fatal("legacy NULL store name was not preserved")
	}
	exec(t, f.db, `UPDATE crm_observations SET name='' WHERE brand_id=$1 AND connection_id=$2 AND snapshot_id=$3 AND kind='stock'`,
		c.BrandID, c.ID, latest.Snapshot.ID)
	if err := json.Unmarshal(call(http.MethodGet, path+"?q=LINEN", "", 0, 200), &legacy); err != nil ||
		len(legacy.Stock) != 1 || legacy.Stock[0].StoreName == nil || *legacy.Stock[0].StoreName != "" {
		t.Fatal("legacy empty store name was not preserved")
	}
	call(http.MethodGet, path, "", 1, 404)
	foreignPath := fmt.Sprintf("/workspace/brands/%d/crm/connections/%d/snapshots/%d/assortment", foreign.BrandID, foreign.ID, latest.Snapshot.ID)
	call(http.MethodGet, foreignPath, "", 1, 404)
	call(http.MethodDelete, prefix+"/credentials", "", 0, 200)
	call(http.MethodGet, path, "", 0, 404)
	for i, table := range tables {
		if count(t, f.db, table) != before[i] {
			t.Fatalf("worker modified %s", table)
		}
	}
}

func TestPostgresCRMWorkerFencesProviderRequests(t *testing.T) {
	for _, change := range []string{"revocation", "disable", "owner", "generation", "lease"} {
		t.Run(change, func(t *testing.T) {
			var calls atomic.Int32
			entered := make(chan struct{})
			unblock := make(chan struct{})
			refused := make(chan error, 1)
			f := newCRMFixture(t, crmSyncFixture{read: func(ctx context.Context, cfg integration.ConnectionConfig, _ integration.Credentials) (integration.Snapshot, error) {
				release, err := integration.OpenRequestGate(ctx, cfg.ExpectedAccount)
				if err != nil {
					return integration.Snapshot{}, err
				}
				calls.Add(1)
				close(entered)
				select {
				case <-unblock:
				case <-ctx.Done():
				}
				release(0)
				second, err := integration.OpenRequestGate(ctx, cfg.ExpectedAccount)
				if err == nil {
					defer second(0)
					calls.Add(1)
				}
				refused <- err
				return snapshotFixture(cfg), nil // Even an uncooperative adapter cannot publish.
			}})
			c := f.create(t, 0)
			store := postgresql.NewCRMQueue(f.db)
			stop := runCRMWorker(t, f, store)
			job, err := f.crm.StartSync(f.ctx, f.owners[0], c.BrandID, c.ID, "fence")
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("no worker request")
			}
			switch change {
			case "revocation", "disable":
				if _, err := f.crm.Disconnect(f.ctx, f.owners[0], c.BrandID, c.ID, change == "revocation"); err != nil {
					t.Fatal(err)
				}
			case "owner":
				exec(t, f.db, `UPDATE brand_memberships SET role='staff' WHERE brand_id=$1 AND user_id=$2`, c.BrandID, f.owners[0])
			case "generation":
				exec(t, f.db, `UPDATE crm_connections SET config_generation=config_generation+1 WHERE id=$1`, c.ID)
			case "lease":
				exec(t, f.db, `UPDATE crm_jobs SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE id=$1`, job.ID)
			}
			close(unblock)
			select {
			case err := <-refused:
				if !errors.Is(err, usecase.ErrCRMLeaseLost) {
					t.Fatalf("guard accepted stale authority: %v", err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("next request did not return")
			}
			stop()
			if calls.Load() != 1 || count(t, f.db, "crm_snapshots") != 0 || count(t, f.db, "crm_observations") != 0 {
				t.Fatal("stale worker sent another request or published data")
			}
		})
	}
}

func TestPostgresCRMWorkerHeartbeatAndRestart(t *testing.T) {
	var attempts atomic.Int32
	started := make(chan struct{})
	provider := crmSyncFixture{read: func(ctx context.Context, cfg integration.ConnectionConfig, _ integration.Credentials) (integration.Snapshot, error) {
		release, err := integration.OpenRequestGate(ctx, cfg.ExpectedAccount)
		if err != nil {
			return integration.Snapshot{}, err
		}
		defer release(0)
		if attempts.Add(1) == 1 {
			close(started)
			<-ctx.Done()
			return integration.Snapshot{}, ctx.Err()
		}
		return snapshotFixture(cfg), nil
	}}
	f := newCRMFixture(t, provider)
	c := f.create(t, 0)
	q := postgresql.NewCRMQueue(f.db)
	stop := runCRMWorker(t, f, q)
	job, err := f.crm.StartSync(f.ctx, f.owners[0], c.BrandID, c.ID, "restart")
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("first attempt did not start")
	}
	running := awaitCRMJob(t, f, q, job, "running")
	if running.LeaseUntil == nil || count(t, f.db, "crm_snapshots") != 0 {
		t.Fatal("invalid lease or premature snapshot")
	}
	ctx, cancel := context.WithTimeout(f.ctx, 12*time.Second)
	defer cancel()
	for {
		current, err := q.Get(ctx, f.owners[0], c.BrandID, c.ID, job.ID)
		if err != nil {
			t.Fatal("no heartbeat before deadline", err)
		}
		if current.LeaseUntil != nil && current.LeaseUntil.After(*running.LeaseUntil) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	stop()
	if count(t, f.db, "crm_snapshots") != 0 {
		t.Fatal("shutdown published a partial snapshot")
	}
	exec(t, f.db, `UPDATE crm_jobs SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE id=$1`, job.ID)
	restarted := postgresql.NewCRMQueue(f.db)
	runCRMWorker(t, f, restarted)
	result := awaitCRMJob(t, f, restarted, job, "succeeded")
	if result.Attempts != 2 || result.Fence <= running.Fence || count(t, f.db, "crm_snapshots") != 1 {
		t.Fatal("restart did not recover exactly one complete snapshot with a new fence")
	}
}

func TestPostgresCRMWorkerGlobalClaimLimit(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	first := f.create(t, 0)
	second := f.create(t, 1)
	f.reopenVerification(t, 0)
	third, err := f.crm.Create(f.ctx, f.owners[0], f.brands[0], "moysklad", crmTestSettings,
		integration.BearerToken(crmToken+"-other-account"))
	if err != nil {
		t.Fatal(err)
	}
	firstDB, firstPID := auditConnection(t, f.db)
	secondDB, secondPID := auditConnection(t, f.db)
	thirdDB, thirdPID := auditConnection(t, f.db)
	if firstPID == secondPID || firstPID == thirdPID || secondPID == thirdPID {
		t.Fatal("replicas must use separate PostgreSQL sessions")
	}
	firstWorker := postgresql.NewCRMQueue(firstDB)
	secondWorker := postgresql.NewCRMQueue(secondDB)
	thirdWorker := postgresql.NewCRMQueue(thirdDB)
	for i, connection := range []usecase.CRMConnection{first, third, second} {
		owner := f.owners[0]
		if connection.BrandID == second.BrandID {
			owner = f.owners[1]
		}
		if _, err := firstWorker.Enqueue(f.ctx, owner, connection.BrandID, connection.ID,
			fmt.Sprintf("capacity-%d", i), [32]byte{}); err != nil {
			t.Fatal(err)
		}
	}
	type claim struct {
		job usecase.CRMJob
		err error
	}
	start := make(chan struct{})
	results := make(chan claim, 3)
	for i, queue := range []*postgresql.CRMQueue{firstWorker, secondWorker, thirdWorker} {
		go func() {
			<-start
			ctx, cancel := context.WithTimeout(f.ctx, 2*time.Second)
			defer cancel()
			for ctx.Err() == nil {
				job, ok, err := queue.ClaimForBrands(ctx, fmt.Sprintf("replica-%d", i), f.brands[:])
				if ok || err != nil && ctx.Err() == nil {
					results <- claim{job, err}
					return
				}
				time.Sleep(10 * time.Millisecond)
			}
			results <- claim{}
		}()
	}
	close(start)
	leased := make(map[int64]usecase.CRMJob, 2)
	for range 3 {
		result := <-results
		if result.err != nil {
			t.Fatal(result.err)
		}
		if result.job.ID > 0 {
			leased[result.job.ConnectionID] = result.job
		}
	}
	a, firstLeased := leased[first.ID]
	_, thirdLeased := leased[third.ID]
	if len(leased) != 2 || !firstLeased || !thirdLeased || first.Account == third.Account {
		t.Fatal("expected exactly two leases for the oldest jobs on distinct accounts")
	}
	if _, err = firstWorker.Cancel(f.ctx, f.owners[0], first.BrandID, first.ID, a.ID); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := thirdWorker.ClaimForBrands(f.ctx, "third", []int64{second.BrandID}); err != nil || !ok {
		t.Fatalf("worker could not claim available capacity: %v", err)
	}
}

func TestPostgresCRMWorkerQuotaAndRetry(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	c := f.create(t, 0)
	q := postgresql.NewCRMQueue(f.db)
	replica, _ := auditConnection(t, f.db)
	other := postgresql.NewCRMQueue(replica)
	var fingerprint [32]byte
	job, err := q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "quota", fingerprint)
	if err != nil {
		t.Fatal(err)
	}
	lease, found, err := q.Claim(f.ctx, "first")
	if err != nil || !found {
		t.Fatalf("claim: %v", err)
	}
	hold, err := q.AcquireProviderSlot(f.ctx, "moysklad", c.Account, "first")
	if err != nil {
		t.Fatal(err)
	}
	try := func(account integration.AccountID, timeout time.Duration) error {
		ctx, cancel := context.WithTimeout(f.ctx, timeout)
		defer cancel()
		release, err := other.AcquireProviderSlot(ctx, "moysklad", account, "second")
		if release != nil {
			release(0)
		}
		return err
	}
	if err = try(crmAccountB, 100*time.Millisecond); err != nil {
		t.Fatalf("unrelated account blocked: %v", err)
	}
	if err = try(c.Account, 100*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("parallel same-account slot allowed: %v", err)
	}
	if err = try("", 100*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("discovery bypassed account hold: %v", err)
	}
	hold(time.Second)
	if err = try("", 350*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("discovery bypassed account pause: %v", err)
	}
	wait, stop := context.WithTimeout(t.Context(), 3*time.Second)
	defer stop()
	unknown, err := q.AcquireProviderSlot(wait, "moysklad", "", "discovery")
	if err != nil {
		t.Fatal(err)
	}
	if err = try("", 100*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("parallel provisional provider request allowed: %v", err)
	}
	if err = try(c.Account, 100*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("account bypassed discovery hold: %v", err)
	}
	unknown(time.Second)
	if err = try(c.Account, 350*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("cooldown ignored: %v", err)
	}
	moment := time.Now()
	retry, err := q.FinishAttempt(f.ctx, lease, "provider_unavailable", true, 3*time.Second)
	if err != nil || retry.ID != job.ID || retry.State != "retrying" || retry.AvailableAt.Before(moment.Add(3*time.Second)) {
		t.Fatalf("Retry-After not honored: %+v %v", retry, err)
	}
	if _, found, err = other.Claim(f.ctx, "restarted"); err != nil || found {
		t.Fatalf("retry was eligible too early: %v", err)
	}
}

func TestPostgresCRMQuotaRecovery(t *testing.T) {
	for _, fail := range []bool{false, true} {
		t.Run(fmt.Sprintf("persistent_failure_%t", fail), func(t *testing.T) {
			db := testDB(t)
			migrate(t, db)
			// Sequence increments survive a transaction that rolls back.
			exec(t, db, `CREATE SEQUENCE release_attempt;
              CREATE FUNCTION fail_release() RETURNS trigger LANGUAGE plpgsql AS $$
              BEGIN
                IF nextval('release_attempt') <= TG_ARGV[0]::int THEN
                    RAISE EXCEPTION 'synthetic release failure';
                END IF;
                RETURN NEW;
              END $$`)
			failures := 1
			if fail {
				failures = 3
			}
			exec(t, db, fmt.Sprintf(`CREATE TRIGGER release_fault BEFORE UPDATE ON crm_provider_quota
                FOR EACH ROW WHEN (OLD.holder IS NOT NULL AND NEW.holder IS NULL)
                EXECUTE FUNCTION fail_release('%d')`, failures))
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			release, err := postgresql.NewCRMQueue(db).AcquireProviderSlot(ctx, "moysklad", crmAccountA, "old")
			if err != nil {
				t.Fatal(err)
			}
			cancel()
			release(45 * time.Second)
			var attempts int
			if err = db.Get(&attempts, "SELECT last_value FROM release_attempt"); err != nil || attempts != min(failures+1, 3) {
				t.Fatalf("unexpected attempts %d: %v", attempts, err)
			}
			var safe bool
			if fail {
				// Simulate recovery after the 24s HTTP window but before Retry-After.
				exec(t, db, `UPDATE crm_provider_quota SET hold_until=hold_until-interval '26 seconds' WHERE holder='old'`)
				err = db.Get(&safe, `SELECT hold_until > clock_timestamp()+interval '59 minutes' FROM crm_provider_quota WHERE holder='old'`)
			} else {
				err = db.Get(&safe, `SELECT holder IS NULL AND hold_until IS NULL AND
                  next_at-clock_timestamp() BETWEEN interval '43 seconds' AND interval '46 seconds'
                  FROM crm_provider_quota WHERE quota_key=$1`, crmAccountA)
			}
			if err != nil || !safe {
				t.Fatalf("missing or incorrect cooldown: %v", err)
			}
			replica, _ := auditConnection(t, db)
			restarted := postgresql.NewCRMQueue(replica)
			for _, key := range []integration.AccountID{"", crmAccountA} {
				probe, stop := context.WithTimeout(t.Context(), 200*time.Millisecond)
				_, err = restarted.AcquireProviderSlot(probe, "moysklad", key, "early")
				stop()
				if !errors.Is(err, context.DeadlineExceeded) {
					t.Fatalf("premature admission: %v", err)
				}
			}
			// Advance only this isolated schema past both possible horizons.
			exec(t, db, `UPDATE crm_provider_quota SET hold_until=hold_until-interval '2 hours',
                next_at=next_at-interval '2 hours'`)
			retry, stop := context.WithTimeout(t.Context(), time.Second)
			defer stop()
			current, err := restarted.AcquireProviderSlot(retry, "moysklad", crmAccountA, "new")
			if err != nil {
				t.Fatal(err)
			}
			release(0)
			if err = db.Get(&safe, `SELECT holder='new' AND hold_until>clock_timestamp() FROM crm_provider_quota WHERE quota_key=$1`, crmAccountA); err != nil || !safe {
				t.Fatal("stale release replaced current holder")
			}
			current(0)
		})
	}
}

func TestPostgresCRMReplacementRechecksAfterQuotaWait(t *testing.T) {
	entered := make(chan struct{})
	sent := make(chan struct{}, 1)
	f := newCRMFixture(t, crmProvider{check: func(ctx context.Context, c integration.ConnectionConfig, secret integration.Credentials) (integration.ConnectionIdentity, error) {
		if c.ExpectedAccount != "" {
			close(entered)
			release, err := integration.OpenRequestGate(ctx, "")
			if err != nil {
				return integration.ConnectionIdentity{}, err
			}
			defer release(0)
			sent <- struct{}{}
		}
		return (crmProvider{}).CheckConnection(ctx, c, secret)
	}})
	c := f.create(t, 0)
	f.reopenVerification(t, 0)
	q := postgresql.NewCRMQueue(f.db)
	f.crm.ConfigureSync(q, true)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	hold, err := q.AcquireProviderSlot(ctx, "moysklad", crmAccountB, "other")
	if err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		_, err := f.crm.ReplaceCredentials(ctx, f.owners[0], c.BrandID, c.ID, integration.BearerToken(crmToken+"-replacement"))
		result <- err
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("no verification")
	}
	select {
	case <-sent:
		t.Fatal("new bearer bypassed another account's hold")
	case <-time.After(200 * time.Millisecond):
	}
	if _, err = f.crm.Disconnect(ctx, f.owners[0], c.BrandID, c.ID, true); err != nil {
		t.Fatal(err)
	}
	hold(0)
	if err = <-result; !errors.Is(err, usecase.ErrConflict) || len(sent) != 0 {
		t.Fatalf("stale replacement dispatched: %v", err)
	}
}
