package handler

import (
	"fmt"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"strings"
	"testing"
)

func TestPostgresHTTPReviews(t *testing.T) {
	h, db, buyer, other, product, variant := auditHTTP(t)
	h.SetReviews(usecase.NewReviews(postgresql.NewReviews(db)))
	h.SetOrders(usecase.NewOrders(postgresql.NewSandboxOrders(db)))
	path := fmt.Sprintf("/products/%d/reviews", product)
	buyer.call("POST", path, `{"rating":5,"text":"good"}`, 403)
	for _, body := range []string{`{"rating":0,"text":"x"}`, `{"rating":6,"text":"x"}`, `{"rating":4,"text":" "}`, `{"rating":4,"text":"x","user_id":1}`} {
		buyer.call("POST", path, body, 400)
	}
	buyer.call("GET", path+"?limit=101", "", 400)
	buyer.call("GET", path+"?sort=bad", "", 400)
	buyer.call("POST", "/cart/items", fmt.Sprintf(`{"product_variant_id":%d,"quantity":1}`, variant), 200)
	order := pvmDecode[orderResponse](t, buyer.call("POST", "/orders", `{}`, 201))
	buyer.call("POST", path, `{"rating":5,"text":"good"}`, 403)
	var uid int64
	if err := db.Get(&uid, `SELECT user_id FROM orders WHERE id=$1`, order.ID); err != nil {
		t.Fatal(err)
	}
	pay := postgresql.NewPayments(db)
	a, err := pay.Begin(t.Context(), uid, order.ID, strings.Repeat("d", 32), "return")
	if err != nil {
		t.Fatal(err)
	}
	if err = pay.Apply(t.Context(), a, payments.ProviderPayment{ID: "http-review-payment", Amount: a.Amount, Status: "succeeded", CapturedAt: a.Created}); err != nil {
		t.Fatal(err)
	}
	buyer.call("POST", path, `{"rating":5,"text":"<script>"}`, 201)
	other.call("POST", path, `{"rating":1,"text":"x"}`, 403)
	other.call("PUT", path+"/me", `{"rating":1,"text":"x"}`, 404)
	other.call("DELETE", path+"/me", "", 404)
	// Repeated denied and duplicate requests consume the same persisted quota.
	for i := 0; i < 7; i++ {
		other.call("POST", path, `{"rating":1,"text":"x"}`, 403)
	}
	other.call("POST", path, `{"rating":1,"text":"x"}`, 429)
	for i := 0; i < 7; i++ {
		buyer.call("POST", path, `{"rating":5,"text":"again"}`, 409)
	}
	buyer.call("POST", path, `{"rating":5,"text":"again"}`, 429)
	if _, err := db.Exec(`UPDATE review_write_events SET created_at=now()-interval '2 minutes' WHERE user_id=$1`, uid); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		buyer.call("PUT", path+"/me", `{"rating":3,"text":"edit"}`, 200)
	}
	buyer.call("PUT", path+"/me", `{"rating":3,"text":"edit"}`, 429)
}
