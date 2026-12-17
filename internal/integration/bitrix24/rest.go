package bitrix24

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"regexp"
	"time"

	i "srez/internal/integration"
	"srez/internal/integration/providerhttp"
)

// Only the explicitly selected cloud tenant can be used. The application
// bootstrap never constructs this client or infers a tenant from a secret.
var cloudHost = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.bitrix24\.(?:ru|com)$`)
var webhook = regexp.MustCompile(`^https://([a-z0-9.-]+)/rest/(?:api/)?([1-9][0-9]{0,17})/([a-zA-Z0-9_-]{16,128})/?$`)

func NewREST3(approvedHost string) (*Adapter, error) {
	if !cloudHost.MatchString(approvedHost) {
		return nil, failure(i.InvalidConfig)
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			if network != "tcp" || address != approvedHost+":443" {
				return nil, providerhttp.ErrDestination
			}
			ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			d := net.Dialer{Timeout: 2 * time.Second}
			return providerhttp.DialResolved(ctx, approvedHost, net.DefaultResolver.LookupNetIP, d.DialContext)
		},
		DisableKeepAlives: true, TLSHandshakeTimeout: 5 * time.Second,
		ResponseHeaderTimeout: 8 * time.Second, MaxResponseHeaderBytes: 32 << 10,
	}
	return &Adapter{transport: transport, host: approvedHost}, nil
}

const simulatorHost = "pilot.bitrix24.invalid"

func (a *Adapter) endpoint(c i.Credentials) (string, string, error) {
	m := webhook.FindStringSubmatch(c.Secret())
	if m == nil || a.transport == nil {
		return "", "", failure(i.InvalidConfig)
	}
	if a.host == "" {
		if m[1] != simulatorHost || m[2] != "1" {
			return "", "", failure(i.InvalidConfig)
		}
	} else if m[1] != a.host {
		return "", "", failure(i.AccountMismatch)
	}
	return "https://" + m[1] + "/rest/api/" + m[2] + "/" + m[3] + "/", m[3], nil
}

func transportFailure(ctx context.Context, err error) error {
	var network net.Error
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		return failure(i.Canceled)
	case errors.Is(ctx.Err(), context.DeadlineExceeded), errors.Is(err, context.DeadlineExceeded), errors.As(err, &network) && network.Timeout():
		return failure(i.RequestTimeout)
	default:
		return failure(i.ProviderUnavailable)
	}
}

// RoundTrip deliberately does not follow redirects or replay failed POSTs.
// Discard all provider text and transport diagnostics: they may contain a URL.
func (a *Adapter) post(ctx context.Context, c i.Credentials, method string, body any, key string, out any) error {
	base, _, err := a.endpoint(c)
	if err != nil {
		return err
	}
	switch method {
	case "add", "productrow.replace", "update":
		if key == "" {
			return failure(i.InvalidConfig)
		}
	case "list", "field.list", "category.list", "category.stage.list", "productrow.list":
		if key != "" {
			return failure(i.InvalidConfig)
		}
	default:
		return failure(i.InvalidConfig)
	}
	data, err := json.Marshal(body)
	if err != nil || len(data) > 1<<20 {
		return failure(i.InvalidConfig)
	}
	release, err := i.OpenRequestGate(ctx, "")
	if err != nil {
		return err
	}
	var cooldown time.Duration
	if release != nil {
		defer func() { release(cooldown) }()
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	if ctx.Err() != nil {
		return transportFailure(ctx, ctx.Err())
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"crm.deal."+method, bytes.NewReader(data))
	if err != nil {
		return failure(i.InvalidConfig)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		digest := sha256.Sum256([]byte("srez:bitrix24:v3:" + method + ":" + key))
		req.Header.Set("Idempotency-Key", hex.EncodeToString(digest[:]))
		// The checkpoint state machine owns retries, including stale connections.
		req.GetBody = nil
	}
	res, err := a.transport.RoundTrip(req)
	if err != nil {
		return transportFailure(ctx, err)
	}
	if res == nil || res.Body == nil {
		return failure(i.InvalidResponse)
	}
	defer res.Body.Close()
	const maxBody = 2 << 20
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxBody+1))
	if err != nil {
		return transportFailure(ctx, err)
	}
	var envelope struct {
		Result json.RawMessage
		Error  json.RawMessage
	}
	invalid := len(raw) > maxBody || json.Unmarshal(raw, &envelope) != nil
	if res.StatusCode != http.StatusOK || len(envelope.Error) > 0 {
		var cause struct{ Code string }
		if !invalid && json.Unmarshal(envelope.Error, &cause) != nil {
			_ = json.Unmarshal(envelope.Error, &cause.Code)
		}
		e := responseError(res.StatusCode, cause.Code, res.Header)
		cooldown = e.RetryAfter
		return e
	}
	if invalid || len(envelope.Result) == 0 || envelope.Result[0] != '{' || json.Unmarshal(envelope.Result, out) != nil {
		return failure(i.InvalidResponse)
	}
	return nil
}

func responseError(status int, code string, h http.Header) *i.Error {
	e := &i.Error{Code: i.RequestRejected, HTTPStatus: status}
	switch {
	case status == 429 || code == "QUERY_LIMIT_EXCEEDED" || code == "OPERATION_TIME_LIMIT" || code == "BITRIX_REST_V3_EXCEPTION_RATELIMITEXCEPTION":
		e.Code = i.RateLimited
		e.RetryAfter = rateLimit(h, time.Now()).RetryAfter
		if code == "OPERATION_TIME_LIMIT" && h.Get("Retry-After") == "" {
			e.RetryAfter = 5 * time.Minute
		}
	case status == 403 || code == "ACCESS_DENIED" || code == "BITRIX_REST_V3_EXCEPTION_ACCESSDENIEDEXCEPTION" || code == "BITRIX_REST_V3_EXCEPTION_INSUFFICIENTSCOPEEXCEPTION":
		e.Code = i.PermissionDenied
	case status == 401 || code == "NO_AUTH_FOUND" || code == "INVALID_CREDENTIALS":
		e.Code = i.InvalidCredentials
	case status == 404 || code == "BITRIX_REST_V3_EXCEPTION_ENTITYNOTFOUNDEXCEPTION":
		e.Code = i.ResourceNotFound
	case status == 408 || status == 504:
		e.Code = i.RequestTimeout
	case status >= 500:
		e.Code = i.ProviderUnavailable
		if h.Get("Retry-After") != "" {
			e.RetryAfter = rateLimit(h, time.Now()).RetryAfter
		}
	case status == 200 && code == "":
		e.Code = i.InvalidResponse
	}
	return e
}
