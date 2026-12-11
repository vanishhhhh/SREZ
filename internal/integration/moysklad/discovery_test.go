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

func TestReplacementBearerQuota(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		want   integration.ErrorCode
	}{
		{"different account", 200, integration.AccountMismatch}, {"rate limited", 429, integration.RateLimited},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			a := testAdapter(t, true, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if tc.status == 429 {
					w.Header().Set("Retry-After", "40")
					w.WriteHeader(429)
					return
				}
				respond(w, map[string]any{"id": storeA, "accountId": acctB, "archived": false})
			})
			var pause time.Duration
			ctx := integration.WithRequestGate(t.Context(), func(ctx context.Context, key integration.AccountID) (func(time.Duration), error) {
				deadline, ok := ctx.Deadline()
				if !ok || time.Until(deadline) > integration.ProviderRequestWindow || key != "" {
					t.Fatal("unverified bearer used saved identity or unbounded lease")
				}
				return func(d time.Duration) { pause = d }, nil
			})
			_, err := a.CheckConnection(ctx, testConfig(), integration.BearerToken(token))
			requireCode(t, err, tc.want)
			if calls.Load() != 1 || tc.status == 429 && pause != 40*time.Second {
				t.Fatalf("calls=%d pause=%s", calls.Load(), pause)
			}
		})
	}
}

func TestExpiredGateDoesNotDispatch(t *testing.T) {
	a := testAdapter(t, true, func(http.ResponseWriter, *http.Request) { t.Error("dispatched after deadline") })
	var released bool
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	ctx = integration.WithRequestGate(ctx, func(ctx context.Context, _ integration.AccountID) (func(time.Duration), error) {
		<-ctx.Done()
		return func(time.Duration) { released = true }, nil
	})
	_, err := a.CheckConnection(ctx, testConfig(), integration.BearerToken(token))
	requireCode(t, err, integration.RequestTimeout)
	if !released {
		t.Fatal("leaked slot")
	}
}
