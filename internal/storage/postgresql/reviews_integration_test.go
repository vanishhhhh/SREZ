package postgresql_test

import (
	"errors"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestPostgresReviewsPurchaseOwnershipAndRace(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	r := usecase.NewReviews(postgresql.NewReviews(f.db))
	other := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "reviews_other")
	if _, err := r.Write(ctx, f.product, f.owner, "create", 5, "hello"); !errors.Is(err, usecase.ErrReviewForbidden) {
		t.Fatalf("unpaid accepted: %v", err)
	}
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	_, err := buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	if _, err = r.Write(ctx, f.product, f.owner, "create", 5, "hello"); !errors.Is(err, usecase.ErrReviewForbidden) {
		t.Fatalf("reservation accepted: %v", err)
	}
	pay := postgresql.NewPayments(f.db)
	attempt, err := pay.Begin(ctx, f.owner, order.ID(), strings.Repeat("d", 32), "return")
	pvmCheck(t, err)
	pvmCheck(t, pay.Apply(ctx, attempt, payments.ProviderPayment{ID: "reviews-payment", Amount: attempt.Amount, Status: "succeeded", CapturedAt: attempt.Created}))
	exec(t, f.db, "UPDATE payment_attempts SET provider_captured_at=NULL WHERE id=$1", attempt.ID)
	if _, err = r.Write(ctx, f.product, f.owner, "create", 5, "invalid paid lifecycle"); !errors.Is(err, usecase.ErrReviewForbidden) {
		t.Fatal("historical paid status unlocked a review", err)
	}
	exec(t, f.db, "UPDATE payment_attempts SET provider_captured_at=(SELECT paid_at FROM orders WHERE id=$2) WHERE id=$1", attempt.ID, order.ID())
	_, can, err := r.Mine(ctx, f.product, f.owner)
	pvmCheck(t, err)
	if !can {
		t.Fatal("paid order not eligible")
	}
	// Run the concurrency probe in a fresh budget window after the two
	// intentionally rejected purchase-eligibility probes.
	exec(t, f.db, `UPDATE review_write_events SET created_at=now()-interval '2 minutes' WHERE user_id=$1`, f.owner)
	var wg sync.WaitGroup
	results := make(chan error, 8)
	for range 8 {
		wg.Go(func() { _, e := r.Write(ctx, f.product, f.owner, "create", 5, "hello"); results <- e })
	}
	wg.Wait()
	close(results)
	wins := 0
	for e := range results {
		if e == nil {
			wins++
		} else if !errors.Is(e, usecase.ErrReviewExists) {
			t.Fatal(e)
		}
	}
	if wins != 1 {
		t.Fatalf("got %d reviews", wins)
	}
	if _, err = r.Write(ctx, f.product, other, "update", 1, "attack"); !errors.Is(err, usecase.ErrReviewNotFound) {
		t.Fatalf("foreign edit: %v", err)
	}
	page, err := r.List(ctx, f.product, "newest", 1, 20)
	pvmCheck(t, err)
	if page.ReviewCount != 1 || page.AverageRating != 5 || page.RatingDistribution["5"] != 1 || len(page.Reviews) != 1 || page.Reviews[0].Author.DisplayName != "pvm_test_owner" {
		t.Fatalf("bad aggregate/author: %+v", page)
	}
	// Advance the persisted window after the concurrency burst.
	exec(t, f.db, `UPDATE review_write_events SET created_at=now()-interval '2 minutes' WHERE user_id=$1`, f.owner)
	_, err = r.Write(ctx, f.product, f.owner, "update", 3, "edited")
	pvmCheck(t, err)
	page, err = r.List(ctx, f.product, "newest", 1, 20)
	pvmCheck(t, err)
	if page.AverageRating != 3 || page.Reviews[0].Text != "edited" {
		t.Fatal(page)
	}
	_, err = r.Write(ctx, f.product, f.owner, "delete", 0, "")
	pvmCheck(t, err)
	page, err = r.List(ctx, f.product, "newest", 1, 20)
	pvmCheck(t, err)
	if page.ReviewCount != 0 || len(page.Reviews) != 0 {
		t.Fatal(page)
	}
}

func TestPostgresReviewsRejectCancelledAndExpired(t *testing.T) {
	for _, status := range []string{"cancelled", "expired"} {
		t.Run(status, func(t *testing.T) {
			f := newPVMFixture(t, true)
			ctx := t.Context()
			shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
			orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
			_, err := shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
			pvmCheck(t, err)
			order, err := orders.Checkout(ctx, f.owner)
			pvmCheck(t, err)
			if status == "cancelled" {
				_, err = orders.Cancel(ctx, f.owner, order.ID())
				pvmCheck(t, err)
			} else {
				exec(t, f.db, `UPDATE orders SET created_at=now()-interval '16 minutes',cancel_before=now()-interval '1 minute' WHERE id=$1`, order.ID())
				_, err = orders.Expire(ctx, time.Now().UTC(), 10)
				pvmCheck(t, err)
			}
			reviews := usecase.NewReviews(postgresql.NewReviews(f.db))
			if _, err = reviews.Write(ctx, f.product, f.owner, "create", 5, "bad"); !errors.Is(err, usecase.ErrReviewForbidden) {
				t.Fatalf("%s order accepted: %v", status, err)
			}
		})
	}
}
