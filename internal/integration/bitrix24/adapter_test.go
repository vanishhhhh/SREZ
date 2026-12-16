package bitrix24

import (
	"errors"
	"net/http"
	"testing"
	"time"

	i "srez/internal/integration"
)

func TestSimulatorRetryAfter(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	for value, delay := range map[string]time.Duration{
		"120": 2 * time.Minute, "99999": i.MaxProviderCooldown, "invalid": time.Minute,
		now.Add(3 * time.Minute).Format(http.TimeFormat): 3 * time.Minute,
	} {
		if got := rateLimit(http.Header{"Retry-After": {value}}, now); got.RetryAfter != delay || got.Code != i.RateLimited {
			t.Errorf("%s: got %v, want %v", value, got.RetryAfter, delay)
		}
	}
}

func TestSimulator(t *testing.T) {
	a := NewSimulator()
	const base = "https://pilot.bitrix24.invalid/rest/1/"
	for url, want := range map[string]i.ErrorCode{
		"https://other.invalid/rest/1/srez_mock_valid_1/": i.InvalidConfig,
		base + "srez_mock_denied/":                        i.PermissionDenied,
		base + "srez_mock_offline/":                       i.ProviderUnavailable,
		base + "srez_mock_unknown/":                       i.InvalidCredentials,
	} {
		_, err := a.Discover(t.Context(), i.Secret(url))
		var cause *i.Error
		if !errors.As(err, &cause) || cause.Code != want {
			t.Fatalf("expected %s, got %v", want, err)
		}
	}
	id := int64(0)
	cfg := i.ConnectionConfig{Portal: &i.PortalSettings{Category: &id, Stage: "C7:NEW", KeyField: "UF_CRM_SREZ"}}
	key := i.Secret(base + "srez_mock_valid_1/")
	if _, err := a.CheckConnection(t.Context(), cfg, key); err == nil {
		t.Fatal("stage from another funnel accepted")
	}
	cfg.Portal.Stage = "NEW"
	if _, err := a.CheckConnection(t.Context(), cfg, key); err != nil {
		t.Fatal(err)
	}
	cfg.Portal.KeyField = "UF_CRM_UNKNOWN"
	if _, err := a.CheckConnection(t.Context(), cfg, key); err == nil {
		t.Fatal("unknown field accepted")
	}
}
