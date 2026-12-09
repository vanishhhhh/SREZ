package payments

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestYooKassaCreateUsesExactSnapshotAndStableKey(t *testing.T) {
	y := NewYooKassa("123", "test_dummy")
	key := strings.Repeat("a", 32)
	calls := 0
	y.client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		user, secret, ok := r.BasicAuth()
		if !ok || user != "123" || secret != "test_dummy" || r.URL.String() != yooAPI+"/payments" ||
			r.Method != "POST" || r.Header.Get("Idempotence-Key") != key {
			t.Fatal("wrong request")
		}
		var body struct {
			Amount       amount            `json:"amount"`
			Capture      bool              `json:"capture"`
			Confirmation map[string]string `json:"confirmation"`
			Metadata     map[string]string `json:"metadata"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.Amount != (amount{"10.01", "RUB"}) || !body.Capture ||
			body.Metadata["srez_attempt"] != key || body.Metadata["srez_order"] != "42" ||
			body.Confirmation["type"] != "redirect" || body.Confirmation["return_url"] != "http://localhost:5174/orders/42/payment" {
			t.Fatalf("wrong request payload: %+v", body)
		}
		if calls == 1 {
			return nil, context.DeadlineExceeded
		}
		result := `{"id":"pay-1","status":"pending","amount":{"value":"10.01","currency":"RUB"},"test":true,
  "confirmation":{"confirmation_url":"https://yoomoney.ru/checkout"},"recipient":{"account_id":"123"},
  "metadata":{"srez_attempt":"` + key + `","srez_order":"42"}}`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(result))}, nil
	})
	a := Attempt{ID: key, OrderID: 42, Amount: 1001, ReturnURL: "http://localhost:5174/orders/42/payment"}
	if _, err := y.Create(t.Context(), a); !errors.Is(err, ErrProvider) {
		t.Fatal(err)
	}
	result, err := y.Create(t.Context(), a)
	if err != nil || result.ID != "pay-1" || result.Amount != 1001 {
		t.Fatal(result, err)
	}
}

func TestYooKassaRejectsUnverifiedResults(t *testing.T) {
	for name, change := range map[string][2]string{
		"production":         {"true", "false"},
		"wrong shop":         {"123", "999"},
		"wrong currency":     {"RUB", "USD"},
		"unsafe redirect":    {"yoomoney.ru/checkout", "other.example/checkout"},
		"fractional kopecks": {"10.01", "10.001"},
	} {
		t.Run(name, func(t *testing.T) {
			y := NewYooKassa("123", "test_dummy")
			y.client.Transport = roundTrip(func(*http.Request) (*http.Response, error) {
				response := `{"id":"pay","status":"pending","amount":{"value":"10.01","currency":"RUB"},"test":true,"recipient":{"account_id":"123"},"confirmation":{"confirmation_url":"https://yoomoney.ru/checkout"}}`
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(strings.Replace(response, change[0], change[1], 1)))}, nil
			})
			if _, err := y.Payment(t.Context(), "pay"); !errors.Is(err, ErrProvider) {
				t.Fatal(err)
			}
		})
	}
}

type fixtureStore struct {
	Store
	attempt Attempt
	applied []ProviderPayment
	frozen  bool
	hints   int
}

func (s *fixtureStore) QueueNotification(_ context.Context, id string, _ bool) error {
	if id == s.attempt.ProviderID {
		s.hints++
	}
	return nil
}
func (s *fixtureStore) ByProvider(_ context.Context, id string) (Attempt, error) {
	if id != s.attempt.ProviderID {
		return Attempt{}, ErrNotFound
	}
	return s.attempt, nil
}
func (s *fixtureStore) Apply(_ context.Context, _ Attempt, p ProviderPayment) error {
	s.applied = append(s.applied, p)
	return nil
}
func (s *fixtureStore) Freeze(context.Context, string, bool, int64, bool) error {
	s.frozen = true
	return nil
}

type fixtureProvider struct {
	PaymentProvider
	result ProviderPayment
	gets   int
}

func (p *fixtureProvider) Payment(context.Context, string) (ProviderPayment, error) {
	p.gets++
	return p.result, nil
}

func TestWebhookUsesProviderStatusAndRejectsMismatchedAmount(t *testing.T) {
	db := &fixtureStore{attempt: Attempt{ID: "attempt", OrderID: 42, ProviderID: "payment", Amount: 1000}}
	upstream := &fixtureProvider{result: ProviderPayment{ID: "payment", AttemptID: "attempt", OrderID: "42", Amount: 1000, ShopID: "123", Test: true, Status: "pending"}}
	service := New(db, upstream, "", "123")
	if err := service.Notify(t.Context(), "payment.succeeded", "unknown"); err != nil || upstream.gets != 0 {
		t.Fatal(err)
	}
	for range 2 {
		if err := service.Notify(t.Context(), "payment.succeeded", "payment"); err != nil {
			t.Fatal(err)
		}
	}
	if upstream.gets != 0 || len(db.applied) != 0 || db.hints != 2 {
		t.Fatal("webhook should only enqueue")
	}
	if err := service.sync(t.Context(), db.attempt); err != nil {
		t.Fatal(err)
	}
	if len(db.applied) != 1 || db.applied[0].Status != "pending" {
		t.Fatal(db.applied)
	}
	upstream.result.Amount = 1001
	if err := service.sync(t.Context(), db.attempt); !errors.Is(err, ErrProvider) || len(db.applied) != 1 {
		t.Fatal(err)
	}
}
func TestUnknownOldAttemptUsesManualReconciliation(t *testing.T) {
	db := &fixtureStore{}
	s := New(db, &fixtureProvider{}, "", "123")
	if err := s.sync(t.Context(), Attempt{Created: time.Now().Add(-24 * time.Hour)}); !errors.Is(err, ErrManual) || !db.frozen {
		t.Fatal(err)
	}
}

func TestReconciliationOnlyRejectsNewPayment(t *testing.T) {
	service := New(nil, nil, "", "").ReconciliationOnly()
	if _, err := service.Begin(t.Context(), 1, 1); err != ErrConflict {
		t.Fatal("creation remained enabled", err)
	}
}

func TestPaymentRecoveryRejectsConflictingEvidence(t *testing.T) {
	a := Attempt{ID: "attempt", OrderID: 8, Status: "manual_review", Amount: 100}
	provider := &fixtureProvider{result: ProviderPayment{ID: "provider", AttemptID: a.ID, OrderID: "8", ShopID: "71", Amount: a.Amount, Test: true}}
	service := New(nil, provider, "", "71")
	if _, err := service.VerifyRecovery(t.Context(), a, "provider"); err != nil {
		t.Fatal(err)
	}
	for _, evidence := range []ProviderPayment{
		{ID: "other", AttemptID: "attempt", OrderID: "8", ShopID: "71", Amount: 100, Test: true},
		{ID: "provider", AttemptID: "other", OrderID: "8", ShopID: "71", Amount: 100, Test: true},
		{ID: "provider", AttemptID: "attempt", OrderID: "9", ShopID: "71", Amount: 100, Test: true},
		{ID: "provider", AttemptID: "attempt", OrderID: "8", ShopID: "71", Amount: 100, Test: false},
		{ID: "provider", AttemptID: "attempt", OrderID: "8", ShopID: "72", Amount: 100, Test: true},
		{ID: "provider", AttemptID: "attempt", OrderID: "8", ShopID: "71", Amount: 90, Test: true},
	} {
		provider.result = evidence
		if _, err := service.VerifyRecovery(t.Context(), a, "provider"); err != ErrProvider {
			t.Fatal("conflicting evidence accepted", err)
		}
	}
}
