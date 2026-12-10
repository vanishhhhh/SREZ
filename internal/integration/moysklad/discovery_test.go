package moysklad

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"srez/internal/integration"
)

func discoveryResponse(w http.ResponseWriter, r *http.Request) bool {
	switch r.URL.Path {
	case basePath + storeListPath:
		catalogPage(w, 0, 100, 1, map[string]any{"id": storeA, "accountId": acctA, "name": "Основной склад", "archived": false})
	case basePath + currencyListPath:
		catalogPage(w, 0, 100, 1, map[string]any{"id": rubles, "isoCode": "RUB"})
	default:
		return connectionResponse(w, r, acctA)
	}
	return true
}

func TestMoySkladCRMDiscoveryAndRequestGate(t *testing.T) {
	var sent, checked atomic.Int32
	a := testAdapter(t, true, func(w http.ResponseWriter, r *http.Request) {
		sent.Add(1)
		if !discoveryResponse(w, r) {
			t.Error("unexpected discovery path")
		}
	})
	revoked := errors.New("owner changed")
	var quotaKeys []integration.AccountID
	ctx := integration.WithRequestGate(t.Context(), func(_ context.Context, account integration.AccountID) (func(time.Duration), error) {
		quotaKeys = append(quotaKeys, account)
		if checked.Add(1) > 1 {
			return nil, revoked
		}
		return func(time.Duration) {}, nil
	})
	_, err := a.Discover(ctx, integration.BearerToken(token))
	if !errors.Is(err, revoked) || checked.Load() != 2 || sent.Load() != 1 {
		t.Fatalf("request after gate denial: checked=%d sent=%d error=%v", checked.Load(), sent.Load(), err)
	}
	if len(quotaKeys) != 2 || quotaKeys[0] != "" || quotaKeys[1] != acctA {
		t.Fatalf("unexpected provisional to account quota transition: %v", quotaKeys)
	}
	options, err := a.Discover(t.Context(), integration.BearerToken(token))
	if err != nil || options.Account != acctA || len(options.Stores) != 1 || options.Stores[0].Name != "Основной склад" ||
		len(options.PriceTypes) != 1 || len(options.RUBCurrencies) != 1 || options.RUBCurrencies[0] != rubles {
		t.Fatalf("discovery failed: %v", err)
	}
}

func TestMoySkladCRMRetryAfterGate(t *testing.T) {
	for _, test := range []struct {
		status int
		code   integration.ErrorCode
	}{
		{http.StatusTooManyRequests, integration.RateLimited}, {http.StatusServiceUnavailable, integration.ProviderUnavailable},
	} {
		a := testAdapter(t, true, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Retry-After", "3")
			w.WriteHeader(test.status)
		})
		var cooldown time.Duration
		ctx := integration.WithRequestGate(t.Context(), func(context.Context, integration.AccountID) (func(time.Duration), error) {
			return func(value time.Duration) { cooldown = value }, nil
		})
		_, err := a.ReadCatalog(ctx, testConfig(), integration.BearerToken(token))
		if result := requireCode(t, err, test.code); result.RetryAfter != 3*time.Second || cooldown != result.RetryAfter {
			t.Fatal("account cooldown disagrees with Retry-After")
		}
	}
}
