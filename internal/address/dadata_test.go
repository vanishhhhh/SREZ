package address

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"srez/internal/usecase"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDaDataStreetPayloadAndScope(t *testing.T) {
	const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
	provider := NewDaData("synthetic-key")
	provider.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != endpoint || r.Method != "POST" || r.Header.Get("Authorization") != "Token synthetic-key" {
			t.Fatal("provider route")
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		var body map[string]json.RawMessage
		if json.Unmarshal(raw, &body) != nil || len(body) != 5 || string(body["query"]) != `"Лесная"` ||
			string(body["locations"]) != `[{"country_iso_code":"RU","settlement_fias_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}]` ||
			string(body["from_bound"]) != `{"value":"street"}` || string(body["to_bound"]) != `{"value":"street"}` {
			t.Fatal("wrong upstream payload")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"suggestions":[{"data":{"country_iso_code":"RU","street_with_type":"ул Лесная","settlement_fias_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}},{"data":{"country_iso_code":"RU","street_with_type":"ул Другая","settlement_fias_id":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}}]}`))}, nil
	})
	hints, err := provider.Suggest(t.Context(), "Лесная", &usecase.Locality{ID: id, Level: "settlement"})
	if err != nil || len(hints) != 1 || hints[0].Street != "ул Лесная" {
		t.Fatal(hints, err)
	}
}
func TestDaDataRejectsRedirectTimeoutAndOversizedBody(t *testing.T) {
	for _, mode := range []string{"redirect", "timeout", "large"} {
		t.Run(mode, func(t *testing.T) {
			client := NewDaData("synthetic-key")
			calls := 0
			client.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				switch mode {
				case "timeout":
					<-r.Context().Done()
					return nil, context.DeadlineExceeded
				case "redirect":
					return &http.Response{StatusCode: 302, Header: http.Header{"Location": []string{"https://example.test/"}}, Body: io.NopCloser(strings.NewReader(""))}, nil
				default:
					return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(strings.Repeat("x", 257*1024)))}, nil
				}
			})
			if _, err := client.Suggest(t.Context(), "Лесная", nil); err == nil || calls != 1 {
				t.Fatal("expected one failed call", calls, err)
			}
		})
	}
}
