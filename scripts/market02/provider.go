//go:build marketqa

package main

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"srez/internal/payments"
)

const shop = "qa02-offline"

var noResponse = errors.New("fixture: provider response lost")

// This adapter exists only in the tagged test binary. The standard service
// still checks shop, test flag, order, attempt, amount and refund linkage.
type simulator struct {
	scenario string
	paid     payments.ProviderPayment
}

func (s *simulator) Create(_ context.Context, a payments.Attempt) (payments.ProviderPayment, error) {
	p := payments.ProviderPayment{ID: fmt.Sprintf("qa02-sim-pay-%02d", a.OrderID),
		OrderID: strconv.FormatInt(a.OrderID, 10), AttemptID: a.ID, ShopID: shop, Test: true,
		Amount: a.Amount, Status: "succeeded", CapturedAt: time.Now().UTC().Truncate(time.Microsecond)}
	switch s.scenario {
	case "unknown":
		return payments.ProviderPayment{}, noResponse
	case "manual":
		p.CapturedAt = time.Time{}
	case "pending":
		p.Status = "pending"
		p.CapturedAt = time.Time{}
	}
	s.paid = p
	return p, nil
}
func (s *simulator) Payment(_ context.Context, id string) (payments.ProviderPayment, error) {
	if id != s.paid.ID {
		return payments.ProviderPayment{}, payments.ErrProvider
	}
	return s.paid, nil
}
func (*simulator) Cancel(context.Context, string, string) (payments.ProviderPayment, error) {
	return payments.ProviderPayment{}, payments.ErrConflict
}
func (*simulator) CreateRefund(_ context.Context, r payments.Refund) (payments.ProviderRefund, error) {
	return payments.ProviderRefund{ID: "qa02-sim-" + r.ID, PaymentID: r.ProviderPaymentID, Amount: r.Amount, Status: "succeeded"}, nil
}
func (*simulator) Refund(context.Context, string) (payments.ProviderRefund, error) {
	return payments.ProviderRefund{}, payments.ErrConflict
}

func simulate(ctx context.Context, store payments.Store, buyer, id int64, scenario string) error {
	svc := payments.New(store, &simulator{scenario: scenario}, "http://localhost:5186/orders", shop)
	_, err := svc.Begin(ctx, buyer, id)
	if scenario == "unknown" && errors.Is(err, noResponse) {
		return nil
	}
	if err != nil {
		return err
	}
	if scenario == "full" || scenario == "partial" || scenario == "promo-refund" {
		amount := map[string]int64{"partial": 1000000, "promo-refund": 180000}[scenario]
		for range 2 {
			if err = svc.Refund(ctx, id, fmt.Sprintf("qa02-refund-%02d", id), amount); err != nil {
				return err
			}
		}
	}
	return nil
}
