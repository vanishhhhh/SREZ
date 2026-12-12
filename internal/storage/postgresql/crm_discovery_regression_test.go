package postgresql_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"srez/internal/config"
	"srez/internal/handler"
	"srez/internal/integration"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

const crmDiscoveryStoreA integration.ExternalID = "00000000-0000-0000-0000-000000000011"
const crmDiscoveryStoreB integration.ExternalID = "00000000-0000-0000-0000-000000000012"

type crmDiscoveryProvider struct {
	crmProvider
	account         integration.AccountID
	calls           int
	duringDiscovery func()
}

func (p *crmDiscoveryProvider) Discover(_ context.Context, credentials integration.Credentials) (integration.ConnectionOptions, error) {
	if credentials.BearerToken() != crmToken {
		return integration.ConnectionOptions{}, integration.ErrCredentialUnavailable
	}
	p.calls++
	if p.duringDiscovery != nil {
		p.duringDiscovery()
	}
	account := p.account
	if account == "" {
		account = crmAccountA
	}
	return integration.ConnectionOptions{
		Account:       account,
		Stores:        []integration.StoreOption{{ID: crmDiscoveryStoreA, Name: "Основной склад"}},
		PriceTypes:    []integration.PriceType{{ID: crmTestSettings.PriceType, Name: "Retail"}},
		RUBCurrencies: []integration.ExternalID{crmTestSettings.CurrencyID},
	}, nil
}

func crmDiscoveryHandler(t *testing.T, f crmFixture) *handler.Handler {
	t.Helper()
	h := handler.NewWithUsers(nil)
	h.SetCRM(f.crm)
	if err := h.EnableAuth(f.auth, f.tokens, config.Auth{}); err != nil {
		t.Fatal(err)
	}
	return h
}

func crmDiscoveryCall(t *testing.T, h http.Handler, method, path, body, access string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if access != "" {
		req.Header.Set("Authorization", "Bearer "+access)
	}
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if strings.Contains(res.Body.String(), crmToken) || res.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unsafe CRM response for %s %s: %s", method, path, res.Body.String())
	}
	return res
}

func TestPostgresCRMCreateRejectsClientDiscoveryAndRollsBack(t *testing.T) {
	for _, test := range []struct {
		name string
		body string
	}{
		{
			name: "fabricated options",
			body: fmt.Sprintf(`{"provider":"moysklad","token":%q,"settings":%s,"discovery_cache":{"stores":[{"id":"%s","name":"Поддельный склад"}],"price_types":[],"rub_currency_ids":[]}}`, crmToken, mustJSON(t, crmTestSettings), crmDiscoveryStoreA),
		},
		{
			name: "invalid JSONB string",
			body: fmt.Sprintf(`{"provider":"moysklad","token":%q,"settings":%s,"discovery_cache":{"stores":[{"id":"%s","name":"bad\u0000name"}]}}`, crmToken, mustJSON(t, crmTestSettings), crmDiscoveryStoreA),
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := newCRMFixture(t, crmProvider{})
			path := fmt.Sprintf("/workspace/brands/%d/crm/connections", f.brands[0])
			res := crmDiscoveryCall(t, crmDiscoveryHandler(t, f), http.MethodPost, path, test.body, f.access[0])
			if res.Code != http.StatusBadRequest {
				t.Errorf("client discovery data was not rejected before creation: status=%d", res.Code)
			}
			for _, table := range []string{"crm_connections", "crm_provider_settings", "crm_credentials", "crm_audit_events"} {
				if got := count(t, f.db, table); got != 0 {
					t.Errorf("invalid request left %d rows in %s", got, table)
				}
			}
		})
	}

	t.Run("credential write failure rolls back connection and audit", func(t *testing.T) {
		f := newCRMFixture(t, crmProvider{})
		exec(t, f.db, `INSERT INTO crm_key_usage(key_id,encrypted_count) VALUES ('current',1000000)`)
		settings := mustJSON(t, crmTestSettings)
		body := fmt.Sprintf(`{"provider":"moysklad","token":%q,"settings":%s}`, crmToken, settings)
		path := fmt.Sprintf("/workspace/brands/%d/crm/connections", f.brands[0])
		res := crmDiscoveryCall(t, crmDiscoveryHandler(t, f), http.MethodPost, path, body, f.access[0])
		if res.Code != http.StatusServiceUnavailable {
			t.Fatalf("credential persistence failure status=%d body=%s", res.Code, res.Body.String())
		}
		for _, table := range []string{"crm_connections", "crm_provider_settings", "crm_credentials", "crm_audit_events"} {
			if got := count(t, f.db, table); got != 0 {
				t.Fatalf("failed create left %d rows in %s", got, table)
			}
		}
	})
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestPostgresCRMOptionsUseVerifiedServerDiscovery(t *testing.T) {
	p := &crmDiscoveryProvider{}
	f := newCRMFixture(t, p)
	f.crm.ConfigureSync(postgresql.NewCRMQueue(f.db), true)
	connection := f.create(t, 0)
	h := crmDiscoveryHandler(t, f)
	path := fmt.Sprintf("/workspace/brands/%d/crm/connections/%d/options", connection.BrandID, connection.ID)

	// An account mismatch must not leak options or update connection state.
	p.account = crmAccountB
	beforeAudit := count(t, f.db, "crm_audit_events")
	res := crmDiscoveryCall(t, h, http.MethodGet, path, "", f.access[0])
	if res.Code != http.StatusUnprocessableEntity || count(t, f.db, "crm_audit_events") != beforeAudit {
		t.Fatalf("account mismatch was not rejected cleanly: status=%d body=%s", res.Code, res.Body.String())
	}

	p.account = crmAccountA
	if limited := crmDiscoveryCall(t, h, http.MethodGet, path, "", f.access[0]); limited.Code != http.StatusTooManyRequests {
		t.Fatalf("discovery cooldown was bypassed: %d", limited.Code)
	}
	exec(t, f.db, "UPDATE crm_discovery_limits SET available_at=clock_timestamp()")
	res = crmDiscoveryCall(t, h, http.MethodGet, path, "", f.access[0])
	if res.Code != http.StatusOK {
		t.Fatalf("server discovery failed: status=%d body=%s", res.Code, res.Body.String())
	}
	var options integration.ConnectionOptions
	if err := json.Unmarshal(res.Body.Bytes(), &options); err != nil {
		t.Fatal(err)
	}
	if options.Account != "" || len(options.Stores) != 1 || options.Stores[0].ID != crmDiscoveryStoreA ||
		options.Stores[0].Name != "Основной склад" || len(options.PriceTypes) != 1 || len(options.RUBCurrencies) != 1 {
		t.Fatalf("unexpected server-verified options: %+v", options)
	}
	if p.calls != 2 {
		t.Fatalf("discovery calls=%d, want mismatch and successful server discovery", p.calls)
	}
	if got := count(t, f.db, "crm_audit_events"); got != beforeAudit {
		t.Fatalf("read-only discovery wrote %d audit events", got-beforeAudit)
	}
	current, err := f.crm.Get(f.ctx, f.owners[0], connection.BrandID, connection.ID)
	if err != nil || !current.LastCheckedAt.Equal(connection.LastCheckedAt) || current.ConfigGeneration != connection.ConfigGeneration ||
		current.CredentialGeneration != connection.CredentialGeneration || current.State != usecase.CRMActive {
		t.Fatalf("discovery changed connection state or generations: %+v %v", current, err)
	}
}

func TestPostgresCRMDiscoveryDuringDisconnect(t *testing.T) {
	for _, revoke := range []bool{false, true} {
		t.Run(fmt.Sprintf("revoke=%t", revoke), func(t *testing.T) {
			p := &crmDiscoveryProvider{}
			f := newCRMFixture(t, p)
			f.crm.ConfigureSync(postgresql.NewCRMQueue(f.db), true)
			c := f.create(t, 0)
			// Commit the other request after the credential was opened but
			// before the provider response reaches the caller.
			p.duringDiscovery = func() {
				if _, err := f.crm.Disconnect(f.ctx, f.owners[0], c.BrandID, c.ID, revoke); err != nil {
					t.Fatal(err)
				}
			}
			path := fmt.Sprintf("/workspace/brands/%d/crm/connections/%d/options", c.BrandID, c.ID)
			res := crmDiscoveryCall(t, crmDiscoveryHandler(t, f), http.MethodGet, path, "", f.access[0])
			if res.Code != http.StatusConflict || strings.Contains(res.Body.String(), "Основной склад") || p.calls != 1 {
				t.Fatalf("unstable discovery: %d, calls=%d", res.Code, p.calls)
			}
		})
	}
}

func TestPostgresCRMStaleConnectionUpdatesAreFenced(t *testing.T) {
	for _, action := range []string{"disable", "revoke", "settings", "replacement", "recheck"} {
		for _, event := range []string{"checked", "discovery_cache"} {
			t.Run(action+"/"+event, func(t *testing.T) {
				f := newCRMFixture(t, crmProvider{})
				stale := f.create(t, 0)
				switch action {
				case "recheck":
					f.reopenVerification(t, 0)
					if _, err := f.crm.Check(f.ctx, f.owners[0], f.brands[0], stale.ID); err != nil {
						t.Fatal(err)
					}
				case "disable":
					if _, err := f.crm.Disconnect(f.ctx, f.owners[0], f.brands[0], stale.ID, false); err != nil {
						t.Fatal(err)
					}
				case "revoke":
					if _, err := f.crm.Disconnect(f.ctx, f.owners[0], f.brands[0], stale.ID, true); err != nil {
						t.Fatal(err)
					}
				case "settings":
					f.reopenVerification(t, 0)
					settings := crmTestSettings
					settings.Stores = []integration.ExternalID{crmDiscoveryStoreB}
					if _, err := f.crm.SetSettings(f.ctx, f.owners[0], f.brands[0], stale.ID, settings); err != nil {
						t.Fatal(err)
					}
				case "replacement":
					f.reopenVerification(t, 0)
					if _, err := f.crm.ReplaceCredentials(f.ctx, f.owners[0], f.brands[0], stale.ID, integration.BearerToken(crmToken+"-replacement")); err != nil {
						t.Fatal(err)
					}
				}

				before, err := f.crm.Get(f.ctx, f.owners[0], f.brands[0], stale.ID)
				if err != nil {
					t.Fatal(err)
				}
				err = postgresql.NewCRM(f.db).WithinCRMBrand(f.ctx, f.brands[0], f.owners[0], func(tx usecase.CRMTx) error {
					_, err := tx.UpdateConnection(f.ctx, stale, event)
					return err
				})
				if !errors.Is(err, usecase.ErrConflict) {
					t.Errorf("stale %s update after %s returned %v, want conflict", event, action, err)
				}

				current, err := f.crm.Get(f.ctx, f.owners[0], f.brands[0], stale.ID)
				if err != nil {
					t.Fatal(err)
				}
				if !current.LastCheckedAt.Equal(before.LastCheckedAt) || current.Diagnostic != before.Diagnostic {
					t.Errorf("late update changed verification timestamp or diagnostic")
				}
				switch action {
				case "disable":
					if current.State != usecase.CRMDisabled || current.ConfigGeneration != stale.ConfigGeneration+1 {
						t.Fatalf("stale update revived disabled connection: %+v", current)
					}
				case "revoke":
					if current.State != usecase.CRMRevoked || current.CredentialGeneration != stale.CredentialGeneration+1 || count(t, f.db, "crm_credentials") != 0 {
						t.Fatalf("stale update revived revoked connection: %+v", current)
					}
				case "settings":
					if current.ConfigGeneration != stale.ConfigGeneration+1 || len(current.Settings.Stores) != 1 || current.Settings.Stores[0] != crmDiscoveryStoreB {
						t.Fatalf("stale update reverted settings: %+v", current)
					}
				case "replacement":
					if current.CredentialGeneration != stale.CredentialGeneration+1 {
						t.Fatalf("stale update reverted credential generation: %+v", current)
					}
				}
			})
		}
	}
}
