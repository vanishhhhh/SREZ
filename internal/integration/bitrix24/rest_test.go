package bitrix24

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	i "srez/internal/integration"
	"strings"
	"testing"
	"time"
)

func TestREST3Contract(t *testing.T) {
	a, err := NewREST3("example.bitrix24.ru")
	if err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"localhost", "example.bitrix24.ru:443", "example.bitrix24.ru.invalid", "127.0.0.1"} {
		if _, err := NewREST3(host); err == nil {
			t.Fatal(host)
		}
	}
	const token = "test_fixture_only_123"
	c := i.Secret("https://example.bitrix24.ru/rest/42/" + token + "/")
	var calls int
	a.transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != "POST" || r.URL.Host != a.host || r.URL.Path != "/rest/api/42/"+token+"/crm.deal.list" || r.Header.Get("Content-Type") != "application/json" {
			t.Fatal("request")
		}
		var params struct {
			Filter     [][]string
			Select     []string
			Pagination pagination
		}
		if json.NewDecoder(r.Body).Decode(&params) != nil || len(params.Filter) != 1 || strings.Join(params.Filter[0], "") != "UF_CRM_123=key" || params.Pagination.Limit != 2 || len(params.Select) < 9 {
			t.Fatal(params)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"result":{"items":[{"id":91,"title":"Test","categoryId":0,"stageId":"NEW","currencyId":"RUB","opportunity":2999.99,"isManualOpportunity":false,"assignedById":42,"UF_CRM_123":"key","UF_CRM_456":"paid"}]}}`))}, nil
	})
	if _, err := a.Discover(t.Context(), i.Secret("https://other.bitrix24.ru/rest/42/"+token+"/")); err == nil {
		t.Fatal("tenant")
	}
	found, err := a.find(t.Context(), c, Snapshot{Key: "key", KeyField: "UF_CRM_123"}, dealTarget{"UF_CRM_456", "NEXT"})
	if err != nil || len(found) != 1 || found[0].Amount != "2999.99" || found[0].Payment != "paid" || calls != 1 {
		t.Fatal(found, err)
	}
	var cooldown time.Duration
	ctx := i.WithRequestGate(t.Context(), func(context.Context, i.AccountID) (func(time.Duration), error) {
		return func(d time.Duration) { cooldown = d }, nil
	})
	a.transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 503, Header: http.Header{"Retry-After": {"83"}}, Body: io.NopCloser(strings.NewReader(`{"error":{"code":"QUERY_LIMIT_EXCEEDED","message":"test_fixture_only_123"}}`))}, nil
	})
	_, err = a.Discover(ctx, c)
	var cause *i.Error
	if !errors.As(err, &cause) || cause.Code != i.RateLimited || cooldown != 83*time.Second || strings.Contains(err.Error(), token) {
		t.Fatal("error mapping")
	}
}
