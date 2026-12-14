package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"srez/internal/payments"
)

type notificationTestStore struct {
	payments.Store
	checks int
	fail   bool
}

func (s *notificationTestStore) QueueNotification(_ context.Context, id string, refund bool) error {
	if id == "payment-1" && !refund {
		s.checks++
		if s.fail {
			return errors.New("synthetic database outage")
		}
	}
	return nil
}
func TestSandboxPaymentHTTPRejectsBuyerAmountAndOperatorWithoutToken(t *testing.T) {
	db := &notificationTestStore{}
	h := New(nil, nil, nil)
	h.SetPayments(payments.New(db, nil, "", ""), "independent-fixture-token-not-a-secret")
	h.router.POST("/orders/:id/payment", func(c *gin.Context) { h.paymentMutation(c, false) })
	call := func(path, body string) int {
		r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.router.ServeHTTP(w, r)
		return w.Code
	}
	if got := call("/orders/1/payment", `{"amount_kopecks":1}`); got != 400 {
		t.Fatal(got)
	}
	if got := call("/internal/payments/orders/1/refunds", `{}`); got != 404 {
		t.Fatal(got)
	}
	for range 2 {
		if got := call("/payments/yookassa/webhook", `{"type":"notification","event":"payment.succeeded","object":{"id":"payment-1","status":"succeeded","amount":{"value":"0.01"}}}`); got != 200 {
			t.Fatal(got)
		}
	}
	if db.checks != 2 {
		t.Fatal(db.checks)
	}
	const hint = `{"type":"notification","event":"payment.succeeded","object":{"id":"payment-1"}}`
	db.fail = true
	if got := call("/payments/yookassa/webhook", hint); got != http.StatusServiceUnavailable {
		t.Fatal(got)
	}
	db.fail = false
	if got := call("/payments/yookassa/webhook", hint); got != http.StatusOK {
		t.Fatal(got)
	}
	if got := call("/payments/yookassa/webhook", `{"type":"notification","object":{}}`); got != 400 {
		t.Fatal(got)
	}
}
