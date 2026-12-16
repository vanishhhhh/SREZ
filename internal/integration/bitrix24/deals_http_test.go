package bitrix24

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	i "srez/internal/integration"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestRecoverDealAfterTransientHTTP(t *testing.T) {
	for _, status := range []int{429, 500, 502, 503} {
		for _, suffix := range []string{"add", "productrow.replace", "update"} {
			t.Run(fmt.Sprintf("%d-%s", status, suffix), func(t *testing.T) {
				var s Snapshot
				if err := json.Unmarshal([]byte("{\"key\":\"test:1\",\"title\":\"A\",\"payment\":\"paid\",\"keyField\":\"UF_CRM_SREZ\",\"categoryId\":7,\"stageId\":\"C7:NEW\",\"totalKopecks\":999,\"items\":[{\"name\":\"A\",\"size\":\"S\",\"color\":\"red\",\"rows\":[[1,999]]}]}"), &s); err != nil {
					t.Fatal(err)
				}
				portal := &simulator{}
				failed := false
				a := &Adapter{transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
					res, err := portal.RoundTrip(r)
					if !failed && err == nil && res.StatusCode == http.StatusOK && strings.HasSuffix(r.URL.Path, "crm.deal."+suffix) {
						failed = true
						_ = res.Body.Close()
						return &http.Response{StatusCode: status, Body: http.NoBody}, nil
					}
					return res, err
				})}
				p := Progress{Phase: "search"}
				deliver := func() (string, error) {
					return a.Deliver(t.Context(), i.Secret("https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_1/"), s, "C7:PREPARATION", p, func(next Progress) error { p = next; return nil })
				}
				_, err := deliver()
				want := i.ProviderUnavailable
				if status == http.StatusTooManyRequests {
					want = i.RateLimited
				}
				var typed *i.Error
				if !failed || !errors.As(err, &typed) || typed.Code != want {
					t.Fatalf("want ambiguous write with %s, got %v", want, err)
				}
				result, err := deliver()
				if err != nil || result != "verified" {
					t.Fatalf("read-back failed: %s %v", result, err)
				}
				for _, mutation := range []string{"add", "productrow.replace", "update"} {
					if portal.writes[mutation] != 1 {
						t.Fatalf("mutation %s executed %d times", mutation, portal.writes[mutation])
					}
				}
			})
		}
	}
}
