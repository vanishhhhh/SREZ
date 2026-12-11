package moysklad

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"srez/internal/integration"
)

const (
	host             = "api.moysklad.ru"
	basePath         = "/api/remap/1.2"
	requestTimeout   = 12 * time.Second
	readTimeout      = 6 * time.Minute
	minInterval      = 300 * time.Millisecond
	maxBody          = 4 << 20
	maxDecoded       = 24 << 20
	maxArrayElements = 50000
	maxRequests      = 512
	maxRetryAfter    = integration.MaxProviderCooldown
)

func newHTTPClient(transport http.RoundTripper) *http.Client {
	return &http.Client{
		Transport: transport,
		Timeout:   requestTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func productionTransport() *http.Transport {
	return &http.Transport{
		DialContext:            dialProvider,
		TLSHandshakeTimeout:    5 * time.Second,
		ResponseHeaderTimeout:  8 * time.Second,
		MaxResponseHeaderBytes: 32 << 10,
		DisableKeepAlives:      true,
	}
}

var nonPublicAddresses = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.31.196.0/24"),
	netip.MustParsePrefix("192.52.193.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("192.175.48.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("2620:4f:8000::/48"),
	netip.MustParsePrefix("3fff::/20"),
}
var globalIPv6 = netip.MustParsePrefix("2000::/3")

func publicAddresses(addresses []netip.Addr) bool {
	if len(addresses) == 0 || len(addresses) > 32 {
		return false
	}
	for _, addr := range addresses {
		if addr.Zone() != "" {
			return false
		}
		addr = addr.Unmap()
		if !addr.IsGlobalUnicast() || addr.IsPrivate() || (addr.Is6() && !globalIPv6.Contains(addr)) {
			return false
		}
		for _, prefix := range nonPublicAddresses {
			if prefix.Contains(addr) {
				return false
			}
		}
	}
	return true
}

var errDestination = errors.New("provider destination rejected")

func dialProvider(ctx context.Context, network, address string) (net.Conn, error) {
	if network != "tcp" || address != host+":443" {
		return nil, errDestination
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	dialer := net.Dialer{Timeout: 2 * time.Second}
	return dialResolvedProvider(ctx, net.DefaultResolver.LookupNetIP, dialer.DialContext)
}

func dialResolvedProvider(ctx context.Context,
	lookup func(context.Context, string, string) ([]netip.Addr, error),
	dial func(context.Context, string, string) (net.Conn, error),
) (net.Conn, error) {
	addresses, err := lookup(ctx, "ip", host+".")
	if err != nil {
		return nil, err
	}
	if !publicAddresses(addresses) {
		return nil, errDestination
	}
	for _, addr := range addresses {
		conn, err := dial(ctx, "tcp", net.JoinHostPort(addr.Unmap().String(), "443"))
		if err == nil {
			return conn, nil
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return nil, errDestination
}

type requestBudget struct {
	account               integration.AccountID
	requests, pages, rows int
	decoded               int64
}

func allowedPath(path string) bool {
	switch path {
	case productsPath, variantsPath, priceTypesPath, stockPath, storeListPath, currencyListPath:
		return true
	}
	for _, prefix := range []string{storesPath, currencyPath} {
		if id, ok := strings.CutPrefix(path, prefix); ok {
			return uuid(id)
		}
	}
	return false
}

func (a *Adapter) get(ctx context.Context, budget *requestBudget, token, path string, query url.Values, out any) error {
	if !allowedPath(path) {
		return failure(integration.InvalidConfig)
	}
	if budget.requests >= maxRequests || budget.decoded >= maxDecoded {
		return failure(integration.ResourceLimitExceeded)
	}
	if err := ctx.Err(); err != nil {
		return transportError(ctx, err, integration.ProviderUnavailable)
	}
	select {
	case a.inflight <- struct{}{}:
		defer func() { <-a.inflight }()
	case <-ctx.Done():
		return transportError(ctx, ctx.Err(), integration.ProviderUnavailable)
	}
	if wait := time.Until(a.nextRequest); wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-ctx.Done():
			return transportError(ctx, ctx.Err(), integration.ProviderUnavailable)
		}
	}

	target := a.origin
	target.Path = basePath + path
	target.RawQuery = query.Encode()
	// Start the response window before admission so delayed guards and DB
	// commits cannot extend the HTTP call beyond the durable reservation.
	ctx, cancel := context.WithTimeout(ctx, integration.ProviderRequestWindow)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return failure(integration.InvalidConfig)
	}
	release, err := integration.OpenRequestGate(ctx, budget.account)
	if err != nil {
		return err
	}
	var cooldown time.Duration
	if release != nil {
		defer func() { release(cooldown) }()
	}
	if deadline, _ := ctx.Deadline(); !time.Now().Before(deadline) {
		return failure(integration.RequestTimeout)
	}
	if err := ctx.Err(); err != nil {
		return transportError(ctx, err, integration.ProviderUnavailable)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	// Transport negotiates gzip and exposes the decompressed body.
	a.nextRequest = time.Now().Add(a.interval)
	budget.requests++
	resp, err := a.http.Do(req)
	if err != nil {
		return transportError(ctx, err, integration.ProviderUnavailable)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		code := statusCode(resp.StatusCode)
		result := &integration.Error{Code: code, HTTPStatus: resp.StatusCode}
		if code == integration.RateLimited || code == integration.ProviderUnavailable {
			result.RetryAfter = retryAfter(resp.Header, time.Now())
			cooldown = result.RetryAfter
			if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable {
				cooldown = max(cooldown, time.Second)
			}
		}
		return result
	}
	mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	encoding := resp.Header.Get("Content-Encoding")
	if err != nil || mediaType != "application/json" || (encoding != "" && encoding != "identity") {
		return failure(integration.InvalidResponse)
	}
	limit := min(maxBody, maxDecoded-budget.decoded)
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	budget.decoded += int64(len(raw))
	if int64(len(raw)) > limit {
		return failure(integration.ResourceLimitExceeded)
	}
	if err != nil {
		return transportError(ctx, err, integration.InvalidResponse)
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '{' && raw[0] != '[' || !utf8.Valid(raw) {
		return failure(integration.InvalidResponse)
	}
	if err := inspectResponse(ctx, raw, token); err != nil {
		return err
	}
	if json.Unmarshal(raw, out) != nil {
		return failure(integration.InvalidResponse)
	}
	if err := ctx.Err(); err != nil {
		return transportError(ctx, err, integration.ProviderUnavailable)
	}
	return nil
}

// inspectResponse caps array expansion before typed decoding and detects
// reflected credentials even when their JSON representation is escaped.
func inspectResponse(ctx context.Context, raw []byte, token string) error {
	if bytes.Contains(raw, []byte(token)) {
		return failure(integration.InvalidResponse)
	}
	var containers [32]json.Delim
	depth, elements := 0, 0
	numericToken := strings.Trim(token, "0123456789.-") == ""
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	for {
		if err := ctx.Err(); err != nil {
			return transportError(ctx, err, integration.ProviderUnavailable)
		}
		value, err := decoder.Token()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return failure(integration.InvalidResponse)
		}
		delim, isDelim := value.(json.Delim)
		if isDelim && (delim == ']' || delim == '}') {
			depth--
			continue
		}
		if depth > 0 && containers[depth-1] == '[' {
			elements++
			if elements > maxArrayElements {
				return failure(integration.ResourceLimitExceeded)
			}
		}
		switch v := value.(type) {
		case json.Delim:
			if depth == len(containers) {
				return failure(integration.ResourceLimitExceeded)
			}
			containers[depth] = v
			depth++
		case string:
			if strings.Contains(v, token) {
				return failure(integration.InvalidResponse)
			}
		case json.Number:
			if numericToken {
				if number, ok := decimal(json.RawMessage(v)); ok && strings.Contains(string(number), token) {
					return failure(integration.InvalidResponse)
				}
			}
		}
	}
}

func statusCode(status int) integration.ErrorCode {
	switch status {
	case http.StatusBadRequest:
		return integration.RequestRejected
	case http.StatusUnauthorized:
		return integration.InvalidCredentials
	case http.StatusForbidden:
		return integration.PermissionDenied
	case http.StatusNotFound:
		return integration.ResourceNotFound
	case http.StatusTooManyRequests:
		return integration.RateLimited
	case http.StatusRequestTimeout:
		return integration.RequestTimeout
	}
	if status >= 500 {
		return integration.ProviderUnavailable
	}
	return integration.InvalidResponse
}

func transportError(ctx context.Context, err error, fallback integration.ErrorCode) error {
	var networkError net.Error
	switch {
	case errors.Is(ctx.Err(), context.Canceled), errors.Is(err, context.Canceled):
		return failure(integration.Canceled)
	case errors.Is(ctx.Err(), context.DeadlineExceeded), errors.Is(err, context.DeadlineExceeded),
		errors.As(err, &networkError) && networkError.Timeout():
		return failure(integration.RequestTimeout)
	}
	return failure(fallback)
}

func retryAfter(headers http.Header, now time.Time) time.Duration {
	for _, header := range []struct {
		name string
		unit time.Duration
	}{{"X-Lognex-Retry-After", time.Millisecond}, {"Retry-After", time.Second}} {
		value := headers.Get(header.name)
		if digitsOnly(value) {
			n, err := strconv.ParseUint(value, 10, 64)
			if err != nil || n >= uint64(maxRetryAfter/header.unit) {
				return maxRetryAfter
			}
			return time.Duration(n) * header.unit
		}
	}
	if date, err := http.ParseTime(headers.Get("Retry-After")); err == nil {
		return min(max(date.Sub(now), 0), maxRetryAfter)
	}
	return 0
}

func digitsOnly(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func failure(code integration.ErrorCode) error { return &integration.Error{Code: code} }
