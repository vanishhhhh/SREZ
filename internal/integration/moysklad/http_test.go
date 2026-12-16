package moysklad

import (
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"srez/internal/integration"
)

func TestHTTPFailures(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		want   integration.ErrorCode
		body   string
	}{
		{"bad_request", 400, integration.RequestRejected, token},
		{"unauthenticated", 401, integration.InvalidCredentials, token},
		{"forbidden", 403, integration.PermissionDenied, token},
		{"not_found", 404, integration.ResourceNotFound, token},
		{"quota", 429, integration.RateLimited, token},
		{"unavailable", 503, integration.ProviderUnavailable, token},
		{"syntax", 200, integration.InvalidResponse, "{unclosed"},
		{"null", 200, integration.InvalidResponse, "null"},
		{"truncated", 200, integration.InvalidResponse, "{}"},
		{"wrong_media_type", 200, integration.InvalidResponse, "{}"},
		{"echoed_secret", 200, integration.InvalidResponse, fmt.Sprintf("{\"name\":%q}", token)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			a := testAdapter(t, false, func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				if tc.name == "truncated" {
					w.Header().Set("Content-Length", "200")
				}
				if tc.name == "wrong_media_type" {
					w.Header().Set("Content-Type", "text/html")
				}
				if tc.status == 429 {
					w.Header().Set("X-Lognex-Retry-After", "1250")
					w.Header().Set("Retry-After", "4")
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			})
			_, err := a.CheckConnection(t.Context(), testConfig(), integration.BearerToken(token))
			got := requireCode(t, err, tc.want)
			if tc.status == 429 && got.RetryAfter != 1250*time.Millisecond {
				t.Fatalf("retry delay = %v", got.RetryAfter)
			}
			if calls.Load() != 1 {
				t.Fatal("request was retried")
			}
		})
	}
}

func TestRetryAfter(t *testing.T) {
	now := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		provider, standard string
		want               time.Duration
	}{
		{"", "12", 12 * time.Second},
		{"", now.Add(time.Second).Format(http.TimeFormat), time.Second},
		{"", now.Add(-time.Second).Format(http.TimeFormat), 0},
		{"-", "2", 2 * time.Second},
		{"0", "2", 0},
		{"11111111111111111111111111111111", "", maxRetryAfter},
		{"", "999999", maxRetryAfter},
		{"", "", 0},
	} {
		h := http.Header{}
		h.Set("X-Lognex-Retry-After", tc.provider)
		h.Set("Retry-After", tc.standard)
		if got := retryAfter(h, now); got != tc.want {
			t.Errorf("%q, %q: got %v, want %v", tc.provider, tc.standard, got, tc.want)
		}
	}
}

func TestDecodedBodyLimit(t *testing.T) {
	a := testAdapter(t, true, func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Accept"); got != "application/json;charset=utf-8" {
			t.Errorf("MoySklad Remap JSON Accept header got %q", got)
		}
		if r.Header.Get("Accept-Encoding") != "gzip" {
			t.Error("gzip not negotiated")
		}
		w.Header().Set("Content-Encoding", "gzip")
		gzipWriter := gzip.NewWriter(w)
		_, _ = io.WriteString(gzipWriter, strings.Repeat(" ", maxBody+1))
		_ = gzipWriter.Close()
	})
	_, err := a.CheckConnection(t.Context(), testConfig(), integration.BearerToken(token))
	requireCode(t, err, integration.ResourceLimitExceeded)
}

func TestRedirectIsNeverFollowed(t *testing.T) {
	var diverted atomic.Int32
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		diverted.Add(1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	t.Cleanup(sink.Close)
	a := testAdapter(t, true, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, sink.URL, http.StatusTemporaryRedirect)
	})
	_, err := a.CheckConnection(t.Context(), testConfig(), integration.BearerToken(token))
	requireCode(t, err, integration.InvalidResponse)
	if diverted.Load() != 0 {
		t.Fatal("contacted redirect target")
	}
}

func TestContextBudgetAndSequentialRequests(t *testing.T) {
	active := make(chan struct{})
	release := make(chan struct{})
	var count atomic.Int32
	a := testAdapter(t, false, func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		close(active)
		select {
		case <-release:
			w.WriteHeader(http.StatusUnauthorized)
		case <-r.Context().Done():
		}
	})
	defer close(release)
	cfg := testConfig()
	creds := integration.BearerToken(token)
	first, cancel := context.WithCancel(t.Context())
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		_, err := a.CheckConnection(first, cfg, creds)
		finished <- err
	}()
	select {
	case <-active:
	case <-time.After(5 * time.Second):
		t.Fatal("request never reached HTTP server")
	}
	queued, deadline := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer deadline()
	_, err := a.CheckConnection(queued, cfg, creds)
	requireCode(t, err, integration.RequestTimeout)
	cancel()
	requireCode(t, <-finished, integration.Canceled)
	if count.Load() != 1 {
		t.Fatal("more than one in-flight request")
	}
}

func TestRequestTimeoutAndRecovery(t *testing.T) {
	var calls atomic.Int32
	a := testAdapter(t, false, func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			<-r.Context().Done()
			return
		}
		if !connectionResponse(w, r, acctA) {
			t.Error("unexpected request during recovery")
		}
	})
	a.http.Timeout = 100 * time.Millisecond
	_, err := a.CheckConnection(t.Context(), testConfig(), integration.BearerToken(token))
	requireCode(t, err, integration.RequestTimeout)
	a.http.Timeout = requestTimeout
	if _, err := a.CheckConnection(t.Context(), testConfig(), integration.BearerToken(token)); err != nil {
		t.Fatal(err)
	}
}

func TestPageAndRequestBudgets(t *testing.T) {
	var calls atomic.Int32
	a := testAdapter(t, false, func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		catalogPage(w, 0, 1, 2, productJSON(shirt, false))
	})
	err := a.walk(t.Context(), &requestBudget{pages: maxPages - 1}, token, productsPath, false, func(catalogRow, time.Time) error { return nil })
	requireCode(t, err, integration.ResourceLimitExceeded)
	var target any
	requireCode(t, a.get(t.Context(), &requestBudget{requests: maxRequests}, token, productsPath, nil, &target), integration.ResourceLimitExceeded)
	requireCode(t, a.get(t.Context(), &requestBudget{}, token, storesPath+"unrecognized", nil, &target), integration.InvalidConfig)
	if calls.Load() != 1 {
		t.Fatal("budget allowed an extra request")
	}
}

func TestProductionProfile(t *testing.T) {
	a := New()
	transport := a.http.Transport.(*http.Transport)
	if a.origin.Scheme != "https" || a.origin.Host != host || a.origin.Port() != "" ||
		transport.Proxy != nil || transport.TLSClientConfig != nil || transport.DialTLSContext != nil ||
		!transport.DisableKeepAlives || a.http.Timeout <= 0 || a.interval <= 0 {
		t.Fatal("unexpected production HTTP profile")
	}
	for _, addr := range []string{"127.0.0.1:443", host + ":80", "example.com:443"} {
		if conn, err := transport.DialContext(t.Context(), "tcp", addr); err != errDestination || conn != nil {
			t.Fatalf("allowed unexpected destination %s", addr)
		}
	}
	if err := a.http.CheckRedirect(nil, nil); err != http.ErrUseLastResponse {
		t.Fatal("production redirects enabled")
	}

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("HTTP reached untrusted server")
	}))
	t.Cleanup(server.Close)
	testOrigin, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	a.origin = *testOrigin
	transport.DialContext = (&net.Dialer{}).DialContext
	_, err = a.CheckConnection(t.Context(), testConfig(), integration.BearerToken(token))
	requireCode(t, err, integration.ProviderUnavailable)
}

func TestDNSPolicyAndPinnedDial(t *testing.T) {
	for _, invalid := range []string{
		"0.0.0.0", "127.0.0.1", "10.0.0.1", "100.64.10.1", "169.254.169.254",
		"192.0.2.1", "198.18.0.1", "224.0.0.1", "240.0.0.1", "::",
		"::1", "::ffff:127.0.0.1", "fe80::1%test", "fd00::1", "64:ff9b::a00:1",
		"2002:7f00:1::1", "2001:db8::1", "3fff::1",
	} {
		public := netip.MustParseAddr("8.8.8.8")
		addresses := []netip.Addr{public, netip.MustParseAddr(invalid)}
		conn, err := dialResolvedProvider(t.Context(),
			func(context.Context, string, string) ([]netip.Addr, error) { return addresses, nil },
			func(context.Context, string, string) (net.Conn, error) {
				t.Errorf("dialed on mixed DNS response containing %s", invalid)
				return nil, errDestination
			},
		)
		if conn != nil || err != errDestination {
			t.Fatalf("invalid result for %s", invalid)
		}
	}

	client, peer := net.Pipe()
	defer peer.Close()
	defer client.Close()
	lookups := 0
	conn, err := dialResolvedProvider(t.Context(),
		func(_ context.Context, network, name string) ([]netip.Addr, error) {
			lookups++
			if network != "ip" || name != host+"." {
				t.Errorf("unexpected lookup %s %s", network, name)
			}
			return []netip.Addr{netip.MustParseAddr("::ffff:8.8.8.8")}, nil
		},
		func(_ context.Context, network, address string) (net.Conn, error) {
			if network != "tcp" || address != "8.8.8.8:443" {
				t.Errorf("expected checked IP literal, got %s %s", network, address)
			}
			return client, nil
		},
	)
	if err != nil || conn != client || lookups != 1 {
		t.Fatal("dial failed to pin checked lookup")
	}
}

func TestCredentialFormatting(t *testing.T) {
	credentials := integration.BearerToken(token)
	if strings.Contains(fmt.Sprintf("%+v %#v %s", credentials, credentials, credentials), token) {
		t.Fatal("credential printed")
	}
}

func TestCredentialEchoInDecodedIdentifiers(t *testing.T) {
	a := testAdapter(t, false, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == basePath+priceTypesPath {
			encoded := token[:len(token)-1] + "\\u0030"
			_, _ = fmt.Fprintf(w, "[{\"id\":\"%s\",\"name\":\"Retail\"}]", encoded)
			return
		}
		if !connectionResponse(w, r, acctA) {
			t.Error("unexpected route")
		}
	})
	cfg := testConfig()
	cfg.PriceType = ""
	cfg.CurrencyID = ""
	identity, err := a.CheckConnection(t.Context(), cfg, integration.BearerToken(token))
	requireCode(t, err, integration.InvalidResponse)
	if identity.Account != "" {
		t.Fatal("returned unverified identity")
	}
	requireCode(t, a.validate(cfg, "short-bearer"), integration.InvalidCredentials)
	cfg.Stores = []integration.ExternalID{integration.ExternalID(token)}
	requireCode(t, a.validate(cfg, token), integration.InvalidConfig)
}

func TestCumulativeDecodedBudget(t *testing.T) {
	a := testAdapter(t, true, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Encoding", "gzip")
		gzipWriter := gzip.NewWriter(w)
		_, _ = io.WriteString(gzipWriter, "{}        ")
		_ = gzipWriter.Close()
	})
	budget := &requestBudget{decoded: maxDecoded - 16}
	var target map[string]any
	if err := a.get(t.Context(), budget, token, productsPath, nil, &target); err != nil {
		t.Fatal(err)
	}
	err := a.get(t.Context(), budget, token, productsPath, nil, &target)
	requireCode(t, err, integration.ResourceLimitExceeded)
	if budget.requests != 2 {
		t.Fatal("expected second response to reach cumulative limit")
	}
}

func TestArrayLimitBeforeTypedDecoding(t *testing.T) {
	a := testAdapter(t, false, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "{\"rows\":["+strings.Repeat("{},", maxArrayElements)+"{}]}")
	})
	var decoded collection
	err := a.get(t.Context(), &requestBudget{}, token, productsPath, nil, &decoded)
	requireCode(t, err, integration.ResourceLimitExceeded)
	if decoded.Rows != nil {
		t.Fatal("allocated typed rows before checking response limits")
	}
}

func TestNumericCredentialEcho(t *testing.T) {
	const numberToken = "1234567890123456"
	raw := []byte("{\"freeStock\":1.234567890123456e15}")
	requireCode(t, inspectResponse(t.Context(), raw, numberToken), integration.InvalidResponse)
}
