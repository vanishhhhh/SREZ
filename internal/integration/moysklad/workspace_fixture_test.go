//go:build crm_workspace_fixture

package moysklad

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"srez/internal/config"
	"srez/internal/handler"
	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
	"srez/internal/security"
	"srez/internal/storage/postgresql"
	"srez/internal/testsupport"
	"srez/internal/usecase"
	"srez/migrations"
)

func workspaceFixtureResponse(w http.ResponseWriter, r *http.Request) {
	if discoveryResponse(w, r) {
		return
	}
	archived := r.URL.Query().Get("filter") == "archived=true"
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	switch r.URL.Path {
	case basePath + productsPath:
		id, name := shirt, "Льняная рубашка"
		if archived {
			id, name = scarf, "Шёлковый платок"
		}
		row := productJSON(id, archived)
		row["name"] = name
		row["salePrices"] = priceJSON("459000", rubles)
		catalogPage(w, offset, limit, 1, row)
	case basePath + variantsPath:
		if archived {
			catalogPage(w, offset, limit, 0)
			return
		}
		first := variantJSON(small, "S", "649900")
		first["name"], first["article"] = "Небесный", "LINEN-S"
		first["characteristics"] = append(first["characteristics"].([]map[string]string),
			map[string]string{"id": capID, "name": "Цвет", "value": "Голубой"})
		second := variantJSON(large, "L", "689900")
		second["name"], second["article"] = "<em>Песочный</em>", "LINEN-L"
		second["characteristics"] = append(second["characteristics"].([]map[string]string),
			map[string]string{"id": capID, "name": "Цвет", "value": "Песочный"})
		catalogPage(w, offset, limit, 2, first, second)
	case basePath + stockPath:
		respond(w, []map[string]any{
			{"assortmentId": small, "storeId": storeA, "freeStock": 7},
			{"assortmentId": large, "storeId": storeA, "freeStock": 4},
		})
	default:
		http.NotFound(w, r)
	}
}

// TestCRMWorkspaceFixture serves the real CRM routes for manual QA and Playwright.
// Go test is the only entry point. The provider and database are local fixtures.
func TestCRMWorkspaceFixture(t *testing.T) {
	addr := os.Getenv("SREZ_CRM_FIXTURE_ADDR")
	if addr == "" {
		t.Skip("set SREZ_CRM_FIXTURE_ADDR to run the local workspace fixture")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil || host != "127.0.0.1" || port == "0" {
		t.Fatal("CRM fixture must use a fixed IPv4 loopback port")
	}
	origin := os.Getenv("SREZ_CRM_FIXTURE_ORIGIN")
	parsedOrigin, err := url.Parse(origin)
	if err != nil || parsedOrigin.Scheme != "http" || parsedOrigin.Hostname() != "localhost" ||
		parsedOrigin.Port() == "" || parsedOrigin.Path != "" || parsedOrigin.String() != "http://"+parsedOrigin.Host {
		t.Fatal("CRM fixture requires a localhost frontend origin")
	}
	db := workspaceFixtureDB(t)
	management := usecase.NewManagement(postgresql.NewManagement(db))
	tokens, err := security.NewTokens(security.Digest(rand.Text()), security.Digest(rand.Text()), "srez-fixture", "crm")
	if err != nil {
		t.Fatal(err)
	}
	auth, _, inbox := testsupport.NewAuth(db, security.NewPasswords(2), tokens)
	const email = "crm-owner@example.test"
	owner, err := auth.Register(t.Context(), email, "crm_owner", "CRM Owner", "Local CRM fixture 2026!", true, usecase.CurrentAgreementVersion)
	if err != nil {
		t.Fatal(err)
	}
	if err = inbox.Verify(t.Context(), auth, email, "Local CRM fixture 2026!"); err != nil {
		t.Fatal(err)
	}
	brand, err := management.CreateBrand(t.Context(), owner.ID(), "Мастерская CRM", "crm-workshop")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(t.Context(), `UPDATE brands SET status='active',description='Local CRM fixture',logo_url='https://example.test/fixture.png' WHERE id=$1`, brand.ID()); err != nil {
		t.Fatal(err)
	}
	for _, username := range []string{"crm_staff", "crm_foreign"} {
		email := username + "@example.test"
		user, err := auth.Register(t.Context(), email, username, username, "Local CRM fixture 2026!", true, usecase.CurrentAgreementVersion)
		if err != nil {
			t.Fatal(err)
		}
		if err := inbox.Verify(t.Context(), auth, email, "Local CRM fixture 2026!"); err != nil {
			t.Fatal(err)
		}
		if username == "crm_staff" {
			if _, err := management.Invite(t.Context(), owner.ID(), brand.ID(), username, "editor", "support"); err != nil {
				t.Fatal(err)
			}
			if _, err := management.Invitation(t.Context(), user.ID(), brand.ID(), true); err != nil {
				t.Fatal(err)
			}
		}
	}
	provider := testAdapter(t, true, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == basePath+stockPath {
			var hasSnapshot bool
			if err := db.GetContext(r.Context(), &hasSnapshot, `SELECT EXISTS(SELECT 1 FROM crm_snapshots)`); err != nil {
				t.Error("check fixture snapshot state")
				http.Error(w, "fixture unavailable", http.StatusInternalServerError)
				return
			}
			if hasSnapshot {
				respond(w, []map[string]any{
					{"assortmentId": small, "storeId": storeA, "freeStock": 14},
					{"assortmentId": large, "storeId": storeA, "freeStock": 8},
				})
				return
			}
		}
		workspaceFixtureResponse(w, r)
	})
	provider.pageSize = 100
	registry, err := integration.NewRegistry(provider, bitrix24.NewSimulator())
	if err != nil {
		t.Fatal(err)
	}
	keys, err := integration.ParseCredentialKeys("fixture", "fixture:"+base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{22}, 32)))
	if err != nil {
		t.Fatal(err)
	}
	service := usecase.NewCRM(postgresql.NewCRM(db), registry, keys, []int64{brand.ID()})
	if os.Getenv("SREZ_BITRIX24_SIMULATOR") == "true" {
		service.ConfigureBitrix24([]int64{brand.ID()})
		service.SimulationEnvironment = "browser"
	}
	service.ConfigureSync(postgresql.NewCRMQueue(db), true)
	service.ConfigureImport(postgresql.NewCRMImports(db))
	h := handler.NewWithUsers(usecase.NewUsers(postgresql.NewUsers(db)))
	h.SetManagement(management)
	if os.Getenv("SREZ_CRM_FIXTURE_DISABLED") != "1" {
		h.SetCRM(service)
	}
	var fileImports *postgresql.CRMImports
	if os.Getenv("SREZ_FILE_IMPORT_E2E") == "1" {
		fileImports = postgresql.NewCRMImports(db)
		h.SetFileImports(fileImports)
	}
	if err := h.EnableAuth(auth, tokens, config.Auth{LocalHTTP: true, LocalCookieScope: "crm-fixture", Origin: origin, Attempts: 10}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := signal.NotifyContext(t.Context(), os.Interrupt)
	if service.SimulationEnvironment == "browser" {
		delivered := make(chan struct{})
		go func() {
			defer close(delivered)
			if err := workspaceDeliveries(ctx, db, service, owner.ID(), brand.ID()); err != nil && ctx.Err() == nil {
				t.Error(err)
			}
		}()
		defer func() { cancel(); <-delivered }()
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		service.RunWorker(ctx, func() { t.Error("CRM worker infrastructure error") })
	}()
	defer func() { cancel(); <-done }()
	importDone := make(chan struct{})
	go func() {
		defer close(importDone)
		service.RunImportWorker(ctx, func() { t.Error("Import worker infrastructure error") })
	}()
	defer func() { cancel(); <-importDone }()
	if fileImports != nil {
		fileDone := make(chan struct{})
		go func() {
			defer close(fileDone)
			usecase.RunProductImportWorker(ctx, fileImports.ProcessFile, func() { t.Error("File import infrastructure error") })
		}()
		defer func() { cancel(); <-fileDone }()
	}
	server := h.HTTPServer(addr)
	listener, err := net.Listen("tcp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	fmt.Printf("CRM_WORKSPACE_FIXTURE_READY http://%s studio=/studio/brands/%d\n", addr, brand.ID())
	select {
	case err := <-served:
		if !errors.Is(err, http.ErrServerClosed) {
			t.Fatal(err)
		}
	case <-ctx.Done():
		shutdown, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		if err := server.Shutdown(shutdown); err != nil {
			t.Error(err)
		}
	}
}

func workspaceFixtureDB(t *testing.T) *sqlx.DB {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	u, err := url.Parse(dsn)
	if err != nil || u.Hostname() != "127.0.0.1" || u.Scheme != "postgres" || u.Port() == "" {
		t.Fatal("CRM fixture requires a dedicated local PostgreSQL URL")
	}
	admin, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	schema := "crm_workspace_" + strings.ToLower(rand.Text())
	if _, err := admin.Exec("CREATE SCHEMA " + pq.QuoteIdentifier(schema)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec("DROP SCHEMA " + pq.QuoteIdentifier(schema) + " CASCADE"); err != nil {
			t.Error(err)
		}
	})
	query := u.Query()
	query.Set("search_path", schema+",public")
	u.RawQuery = query.Encode()
	db, err := sqlx.Connect("postgres", u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := migrations.Apply(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	return db
}
