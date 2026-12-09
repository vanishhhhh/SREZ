package handler

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"testing"
	"time"

	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

type reviewPaymentProvider struct {
	payments.PaymentProvider
	payment payments.ProviderPayment
}

func (p *reviewPaymentProvider) Create(_ context.Context, attempt payments.Attempt) (payments.ProviderPayment, error) {
	p.payment = payments.ProviderPayment{
		ID: "review-payment-fixture", AttemptID: attempt.ID, OrderID: strconv.FormatInt(attempt.OrderID, 10),
		ShopID: "review-test-shop", Test: true, Amount: attempt.Amount, Status: "pending",
		Redirect: "https://payment.example.invalid/checkout",
	}
	return p.payment, nil
}

func (p *reviewPaymentProvider) Payment(_ context.Context, id string) (payments.ProviderPayment, error) {
	if id != p.payment.ID {
		return payments.ProviderPayment{}, payments.ErrProvider
	}
	confirmed := p.payment
	confirmed.Status = "succeeded"
	confirmed.CapturedAt = time.Now().UTC()
	confirmed.Redirect = ""
	return confirmed, nil
}

func TestPostgresHTTPProviderPaymentUnlocksReview(t *testing.T) {
	h, db, buyer, other, product, variant := auditHTTP(t)
	h.SetOrders(usecase.NewOrders(postgresql.NewSandboxOrders(db)))
	h.SetReviews(usecase.NewReviews(postgresql.NewReviews(db)))

	// Only the external provider is simulated. The payment and review HTTP
	// routes, reconciliation worker, and PostgreSQL state are real.
	provider := &reviewPaymentProvider{}
	paymentService := payments.New(postgresql.NewPayments(db), provider, "http://localhost/orders", "review-test-shop")
	h.SetPayments(paymentService, "")

	buyer.call(http.MethodPost, "/cart/items", fmt.Sprintf(`{"product_variant_id":%d,"quantity":1}`, variant), http.StatusOK)
	order := pvmDecode[orderResponse](t, buyer.call(http.MethodPost, "/orders", `{}`, http.StatusCreated))
	orderPath := fmt.Sprintf("/orders/%d", order.ID)
	paymentPath := orderPath + "/payment"
	reviewPath := fmt.Sprintf("/products/%d/reviews", product)
	reviewBody := `{"rating":5,"text":"Verified review"}`

	view := pvmDecode[payments.View](t, buyer.call(http.MethodPost, paymentPath, `{}`, http.StatusOK))
	if !view.Test || view.Status != "pending" || view.ConfirmationURL != provider.payment.Redirect {
		t.Fatalf("unexpected checkout payment: %+v", view)
	}
	buyer.call(http.MethodPost, reviewPath, reviewBody, http.StatusForbidden)

	guest := pvmHTTPClient{t: t, h: h}
	guest.call(http.MethodPost, "/payments/yookassa/webhook",
		`{"type":"notification","event":"payment.succeeded","object":{"id":"review-payment-fixture"}}`, http.StatusOK)
	buyer.call(http.MethodPost, reviewPath, reviewBody, http.StatusForbidden)

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	workerDone := make(chan struct{})
	workerErrors := make(chan error, 1)
	go func() {
		defer close(workerDone)
		paymentService.Run(ctx, func(err error) {
			select {
			case workerErrors <- err:
			default:
			}
		})
	}()
	t.Cleanup(func() {
		cancel()
		<-workerDone
	})

	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for view.Status != "succeeded" {
		select {
		case err := <-workerErrors:
			t.Fatalf("payment reconciliation failed: %v", err)
		case <-ctx.Done():
			t.Fatalf("payment reconciliation timed out with status %q", view.Status)
		case <-ticker.C:
			view = pvmDecode[payments.View](t, buyer.call(http.MethodGet, paymentPath, "", http.StatusOK))
		}
	}
	order = pvmDecode[orderResponse](t, buyer.call(http.MethodGet, orderPath, "", http.StatusOK))
	if order.Status != "paid" {
		t.Fatalf("confirmed payment left order in status %q", order.Status)
	}

	other.call(http.MethodPost, reviewPath, reviewBody, http.StatusForbidden)
	buyer.call(http.MethodPost, reviewPath, reviewBody, http.StatusCreated)
	page := pvmDecode[usecase.ReviewPage](t, guest.call(http.MethodGet, reviewPath, "", http.StatusOK))
	if page.ReviewCount != 1 || page.AverageRating != 5 || len(page.Reviews) != 1 || page.Reviews[0].Text != "Verified review" {
		t.Fatalf("unexpected published review: %+v", page)
	}

	authors := pvmDecode[struct {
		Reviews []struct {
			Author map[string]any
		}
	}](t, guest.call(http.MethodGet, reviewPath, "", http.StatusOK))
	if len(authors.Reviews) != 1 || len(authors.Reviews[0].Author) != 1 ||
		authors.Reviews[0].Author["display_name"] != "audit_buyer" {
		t.Fatalf("unexpected public author fields: %+v", authors.Reviews)
	}

	var category string
	if err := db.Get(&category, "SELECT category FROM products WHERE id=$1", product); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE products SET name='Verified original' WHERE id=$1", product); err != nil {
		t.Fatal(err)
	}
	response := guest.call(http.MethodGet, "/products?q=verified&sort=relevance&page=1&limit=1&category="+category, "", http.StatusOK)
	cards := pvmDecode[[]productCardResponse](t, response)
	if len(cards) != 1 || cards[0].ID != product || cards[0].AverageRating != 5 || cards[0].ReviewCount != 1 ||
		response.Header().Get("X-Total-Count") != "1" || response.Header().Get("X-Page") != "1" {
		t.Fatalf("unexpected ranked catalog page: %+v, %v", cards, response.Header())
	}
}
