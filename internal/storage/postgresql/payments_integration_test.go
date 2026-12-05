package postgresql_test

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresSandboxPaymentLifecycle(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	repository := postgresql.NewPayments(f.db)

	_, err := buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	if _, err = repository.Begin(ctx, f.owner+5000, order.ID(), strings.Repeat("z", 32), "return"); !errors.Is(err, payments.ErrNotFound) {
		t.Fatal("foreign order exposed", err)
	}

	var wg sync.WaitGroup
	const attempts = 8
	results := make(chan payments.Attempt, attempts)
	failures := make(chan error, attempts)
	for i := range attempts {
		wg.Go(func() {
			a, err := repository.Begin(ctx, f.owner, order.ID(), fmt.Sprintf("%032x", i+1), "return")
			if err != nil {
				failures <- err
				return
			}
			results <- a
		})
	}
	wg.Wait()
	close(results)
	close(failures)
	for err := range failures {
		t.Fatal(err)
	}
	var a payments.Attempt
	for one := range results {
		if a.ID != "" && one.ID != a.ID {
			t.Fatal("duplicate payment attempt")
		}
		a = one
	}
	if a.Amount != order.TotalKopecks() {
		t.Fatal("amount differs from snapshot")
	}
	event := payments.ProviderPayment{ID: "test-pay-canceled", Amount: a.Amount, Status: "canceled"}
	pvmCheck(t, repository.Apply(ctx, a, event))
	pvmCheck(t, repository.Apply(ctx, a, event))
	next, err := repository.Begin(ctx, f.owner, order.ID(), strings.Repeat("b", 32), "return")
	pvmCheck(t, err)
	if a.ID == next.ID {
		t.Fatal("canceled payment cannot be retried")
	}
	event = payments.ProviderPayment{ID: "test-pay-success", Amount: next.Amount, Status: "succeeded"}
	pvmCheck(t, repository.Apply(ctx, next, event))
	pvmCheck(t, repository.Apply(ctx, next, event))
	paid, err := orders.Get(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if paid.Status() != "paid" {
		t.Fatal(paid.Status())
	}
	var consumed int
	pvmCheck(t, f.db.Get(&consumed, `SELECT count(*) FROM order_reservations
 WHERE order_id=$1 AND consumed_at IS NOT NULL AND released_at IS NULL`, order.ID()))
	if consumed != 1 {
		t.Fatal("expected exactly one consumed hold")
	}
	if err = f.m.DeleteVariant(ctx, f.owner, f.product, f.color, f.variant); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("unresolved paid reservation must retain its variant", err)
	}
	if count(t, f.db, "inventory_balances") != 0 || count(t, f.db, "inventory_movements") != 0 {
		t.Fatal("sandbox lifecycle should not use the Phase 4A ledger")
	}
	if _, err = repository.Begin(ctx, f.owner, order.ID(), strings.Repeat("c", 32), "return"); !errors.Is(err, payments.ErrConflict) {
		t.Fatal(err)
	}

	refund, err := repository.BeginRefund(ctx, order.ID(), "operator-first", 1)
	pvmCheck(t, err)
	repeat, err := repository.BeginRefund(ctx, order.ID(), "operator-first", 1)
	pvmCheck(t, err)
	if repeat.ID != refund.ID || repeat.Amount != 1 {
		t.Fatal(repeat)
	}
	if _, err = repository.BeginRefund(ctx, order.ID(), "operator-first", 2); !errors.Is(err, payments.ErrConflict) {
		t.Fatal(err)
	}
	pvmCheck(t, repository.ApplyRefund(ctx, refund, payments.ProviderRefund{ID: "partial", Amount: 1, Status: "succeeded", PaymentID: event.ID}))
	projected, _, err := f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].PaymentState != "partially_refunded" || projected[0].Total != paid.TotalKopecks() {
		t.Fatal(projected)
	}
	failed, err := repository.BeginRefund(ctx, order.ID(), "operator-canceled", 0)
	pvmCheck(t, err)
	pvmCheck(t, repository.ApplyRefund(ctx, failed, payments.ProviderRefund{ID: "canceled-refund", Amount: failed.Amount, Status: "canceled", PaymentID: event.ID}))
	projected, _, err = f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10, PaymentState: "manual_review"})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].Lifecycle != "paid" || projected[0].Total != paid.TotalKopecks() {
		t.Fatal(projected)
	}
	projected, _, err = f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10, PaymentState: "partially_refunded"})
	pvmCheck(t, err)
	if len(projected) != 0 {
		t.Fatal("canceled outstanding refund appeared as normal partial refund", projected)
	}
	rest, err := repository.BeginRefund(ctx, order.ID(), "operator-rest", 0)
	pvmCheck(t, err)
	if rest.Amount != paid.TotalKopecks()-1 {
		t.Fatal(rest.Amount)
	}
	pvmCheck(t, repository.ApplyRefund(ctx, rest, payments.ProviderRefund{ID: "rest", Amount: rest.Amount, Status: "succeeded", PaymentID: event.ID}))
	view, err := repository.View(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if view.Refunded != paid.TotalKopecks() || view.RefundPending {
		t.Fatal(view)
	}
	projected, _, err = f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10, PaymentState: "refunded"})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].Lifecycle != "paid" || !projected[0].Sandbox {
		t.Fatal(projected)
	}

}

func TestPostgresSandboxLateSuccessCreatesOneRefund(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	buyer := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewSandboxOrders(f.db))
	repository := postgresql.NewPayments(f.db)
	_, err := buyer.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	a, err := repository.Begin(ctx, f.owner, order.ID(), strings.Repeat("a", 32), "return")
	pvmCheck(t, err)
	n, err := orders.Expire(ctx, order.CancelBefore().Add(time.Second), 100)
	pvmCheck(t, err)
	if n != 1 {
		t.Fatal(n)
	}
	event := payments.ProviderPayment{ID: "late-paid", Amount: a.Amount, Status: "succeeded"}
	pvmCheck(t, repository.Apply(ctx, a, event))
	pvmCheck(t, repository.Apply(ctx, a, event))
	saved, err := orders.Get(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if saved.Status() != "expired" {
		t.Fatal(saved.Status())
	}
	refunds, err := repository.DueRefunds(ctx)
	pvmCheck(t, err)
	if len(refunds) != 1 || refunds[0].Amount != a.Amount || refunds[0].ProviderPaymentID != event.ID {
		t.Fatal(refunds)
	}
	projected, _, err := f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10})
	pvmCheck(t, err)
	if len(projected) != 1 || projected[0].Lifecycle != "expired" || projected[0].PaymentState != "refund_pending" || !projected[0].Sandbox {
		t.Fatal(projected)
	}

}
