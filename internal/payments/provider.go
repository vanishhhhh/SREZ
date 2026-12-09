package payments

import (
	"context"
	"errors"
	"time"
)

var (
	ErrNotFound = errors.New("payment or order not found")
	ErrConflict = errors.New("payment action unavailable")
	ErrProvider = errors.New("payment provider unavailable or response invalid")
	ErrManual   = errors.New("payment requires manual reconciliation")
)

type PaymentProvider interface {
	Create(context.Context, Attempt) (ProviderPayment, error)
	Payment(context.Context, string) (ProviderPayment, error)
	Cancel(context.Context, string, string) (ProviderPayment, error)
	CreateRefund(context.Context, Refund) (ProviderRefund, error)
	Refund(context.Context, string) (ProviderRefund, error)
}

type Attempt struct {
	Leased     bool      `db:"-" json:"-"`
	Claim      int64     `db:"claim_generation" json:"-"`
	ID         string    `db:"id" json:"-"`
	OrderID    int64     `db:"order_id" json:"-"`
	Amount     int64     `db:"amount_kopecks" json:"amount_kopecks"`
	ProviderID string    `db:"provider_id" json:"-"`
	Status     string    `db:"status" json:"status"`
	Redirect   string    `db:"redirect_url" json:"confirmation_url,omitempty"`
	ReturnURL  string    `db:"return_url" json:"-"`
	Created    time.Time `db:"created_at" json:"-"`
}
type Refund struct {
	Leased            bool      `db:"-"`
	Claim             int64     `db:"claim_generation" json:"-"`
	ID                string    `db:"id"`
	PaymentID         string    `db:"payment_id"`
	Amount            int64     `db:"amount_kopecks"`
	ProviderID        string    `db:"provider_id"`
	ProviderPaymentID string    `db:"provider_payment_id"`
	Status            string    `db:"status"`
	Created           time.Time `db:"created_at"`
}

type ProviderPayment struct {
	CapturedAt                                       time.Time
	ID, AttemptID, OrderID, ShopID, Status, Redirect string
	Amount                                           int64
	Test                                             bool
}
type ProviderRefund struct {
	ID, PaymentID, Status string
	Amount                int64
}

type View struct {
	Enabled         bool   `json:"enabled"`
	Test            bool   `json:"test"`
	CanPay          bool   `json:"can_pay"`
	Status          string `json:"status"`
	ConfirmationURL string `json:"confirmation_url,omitempty"`
	Refunded        int64  `json:"refunded_kopecks"`
	RefundFailed    bool   `json:"refund_failed"`
	RefundPending   bool   `json:"refund_pending"`
}
