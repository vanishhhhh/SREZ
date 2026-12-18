//go:build crm_workspace_fixture

package moysklad

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"srez/internal/integration"
	"srez/internal/security"
	"srez/internal/storage/postgresql"
	"srez/internal/testsupport"
	"srez/internal/usecase"
)

func quotaService(t *testing.T, db *sqlx.DB, endpoint string, brands []int64) *usecase.CRM {
	t.Helper()
	origin, err := url.Parse(endpoint)
	if err != nil || origin.Scheme != "http" || origin.Hostname() != "127.0.0.1" {
		t.Fatal("expected local mock")
	}
	adapter := New()
	adapter.origin = *origin
	adapter.http = newHTTPClient(&http.Transport{DisableKeepAlives: true})
	registry, err := integration.NewRegistry(adapter)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := integration.ParseCredentialKeys("fixture", "fixture:"+base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{22}, 32)))
	if err != nil {
		t.Fatal(err)
	}
	svc := usecase.NewCRM(postgresql.NewCRM(db), registry, keys, brands)
	svc.ConfigureSync(postgresql.NewCRMQueue(db), true)
	return svc
}

// Re-execute this test binary with a separate pool, worker and HTTP client for
// each brand. The only shared coordination is the fixture's PostgreSQL schema.
func TestCRMQuotaProcesses(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	if id := os.Getenv("SREZ_TEST_QUOTA_BRAND"); id != "" {
		brand, err := strconv.ParseInt(id, 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		dsn, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
		if err != nil || dsn.Hostname() != "127.0.0.1" || dsn.Query().Get("search_path") == "" {
			t.Fatal("expected scoped local DB")
		}
		db, err := sqlx.Connect("postgres", dsn.String())
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		svc := quotaService(t, db, os.Getenv("SREZ_TEST_QUOTA_MOCK"), []int64{brand})
		done := make(chan struct{})
		go func() { defer close(done); svc.RunWorker(ctx, func() { t.Error("worker failed") }) }()
		defer func() { cancel(); <-done }()
		for ctx.Err() == nil {
			var state string
			if err = db.GetContext(ctx, &state, "SELECT state FROM crm_jobs WHERE brand_id=$1", brand); err != nil {
				t.Fatal(err)
			}
			if state == "succeeded" {
				return
			}
			if state == "failed" || state == "cancelled" {
				t.Fatalf("worker job %s", state)
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("worker timed out")
	}
	db := workspaceFixtureDB(t)
	var active atomic.Int32
	var syncing atomic.Bool
	started := make(chan struct{}, 1)
	unblock := make(chan struct{})
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if active.Add(1) != 1 {
			t.Error("concurrent provider requests for same account")
		}
		defer active.Add(-1)
		if syncing.CompareAndSwap(true, false) {
			started <- struct{}{}
			select {
			case <-unblock:
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		workspaceFixtureResponse(w, r)
	}))
	defer mock.Close()
	tokens, err := security.NewTokens(security.Digest("local-qa-jwt"), security.Digest("local-qa-csrf"), "srez", "qa")
	if err != nil {
		t.Fatal(err)
	}
	auth, _, inbox := testsupport.NewAuth(db, security.NewPasswords(2), tokens)
	management := usecase.NewManagement(postgresql.NewManagement(db))
	var brands, owners []int64
	for _, name := range []string{"quota_alpha", "quota_bravo"} {
		email := name + "@example.test"
		user, err := auth.Register(ctx, email, name, name, "Synthetic test password 2026!", true, usecase.CurrentAgreementVersion)
		if err != nil {
			t.Fatal(err)
		}
		if err = inbox.Verify(ctx, auth, email, "Synthetic test password 2026!"); err != nil {
			t.Fatal(err)
		}
		brand, err := management.CreateBrand(ctx, user.ID(), "Quota fixture", name[6:]+"-quota")
		if err != nil {
			t.Fatal(err)
		}
		brands = append(brands, brand.ID())
		owners = append(owners, user.ID())
	}
	svc := quotaService(t, db, mock.URL, brands)
	settings := usecase.CRMSettings{Stores: []integration.ExternalID{storeA}, PriceType: priceA, CurrencyID: rubles, Currency: integration.RUB}
	for i, brand := range brands {
		c, err := svc.Create(ctx, owners[i], brand, ProviderID, settings, integration.BearerToken(fmt.Sprintf("synthetic-worker-token-%d", i)))
		if err != nil || c.Account != acctA {
			t.Fatalf("create: %v", err)
		}
		if _, err = svc.StartSync(ctx, owners[i], brand, c.ID, "quota-job"); err != nil {
			t.Fatal(err)
		}
	}
	var schema string
	if err = db.Get(&schema, "SELECT current_schema()"); err != nil {
		t.Fatal(err)
	}
	dsn, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal("invalid fixture URL")
	}
	q := dsn.Query()
	q.Set("search_path", schema+",public")
	dsn.RawQuery = q.Encode()
	syncing.Store(true)
	results := make(chan error, 2)
	for _, brand := range brands {
		child := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestCRMQuotaProcesses$")
		child.Env = append(os.Environ(), "TEST_DATABASE_URL="+dsn.String(), "SREZ_TEST_QUOTA_MOCK="+mock.URL, fmt.Sprintf("SREZ_TEST_QUOTA_BRAND=%d", brand))
		go func() {
			out, err := child.CombinedOutput()
			if err != nil {
				err = fmt.Errorf("%w: %s", err, out)
			}
			results <- err
		}()
	}
	select {
	case <-started:
	case <-time.After(10 * time.Second):
		close(unblock)
		t.Fatal("worker did not send request")
	}
	discovery := make(chan error, 1)
	go func() {
		_, err := svc.Discovery(ctx, owners[0], brands[0], 0, ProviderID, integration.BearerToken("synthetic-discovery-token"))
		discovery <- err
	}()
	// Require overlap at the job level before checking HTTP serialization.
	readyBy := time.Now().Add(4 * time.Second)
	for {
		var ready bool
		if err = db.GetContext(ctx, &ready, `SELECT (SELECT count(*) FROM crm_jobs WHERE state='running')=2
            AND EXISTS (SELECT 1 FROM crm_discovery_limits)`); err != nil || time.Now().After(readyBy) {
			t.Errorf("workers and discovery did not overlap: %v", err)
			break
		}
		if ready {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	time.Sleep(200 * time.Millisecond)
	close(unblock)
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	if err = <-discovery; err != nil {
		t.Fatal(err)
	}
	var count int
	if err = db.Get(&count, "SELECT count(DISTINCT brand_id) FROM crm_snapshots"); err != nil || count != 2 {
		t.Fatalf("published brands=%d: %v", count, err)
	}
}
