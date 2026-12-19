package payments

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"strconv"
	"time"

	"srez/internal/config"
)

// All writes in Store enforce state and ownership again under transaction locks.
type Store interface {
	Begin(context.Context, int64, int64, string, string) (Attempt, error)
	View(context.Context, int64, int64) (View, error)
	ByProvider(context.Context, string) (Attempt, error)
	Current(context.Context, int64, int64) (Attempt, error)
	Apply(context.Context, Attempt, ProviderPayment) error
	Due(context.Context) ([]Attempt, error)
	BeginRefund(context.Context, int64, string, int64) (Refund, error)
	QueueNotification(context.Context, string, bool) error
	ApplyRefund(context.Context, Refund, ProviderRefund) error
	DueRefunds(context.Context) ([]Refund, error)
	Freeze(context.Context, string, bool, int64, bool) error
}
type Service struct {
	store            Store
	provider         PaymentProvider
	returnURL, shop  string
	creationDisabled bool
}

func New(store Store, provider PaymentProvider, returnURL, shop string) *Service {
	return &Service{store: store, provider: provider, returnURL: returnURL, shop: shop}
}

// Keep the customer on the host that owns the session cookie. Never build
// a redirect from arbitrary request headers or mutate the shared service.
func (s *Service) ForOrigin(origin string) *Service {
	if s.returnURL == config.StoreOrigin+"/orders" && origin == config.StoreWWWOrigin {
		local := *s
		local.returnURL = config.StoreWWWOrigin + "/orders"
		return &local
	}
	return s
}

func (s *Service) ReconciliationOnly() *Service {
	configured := *s
	configured.creationDisabled = true
	return &configured
}

func (s *Service) CreationEnabled() bool {
	return !s.creationDisabled
}

func (s *Service) Begin(ctx context.Context, user, order int64) (View, error) {
	if s.creationDisabled {
		return View{}, ErrConflict
	}
	var key [16]byte
	if _, err := rand.Read(key[:]); err != nil {
		return View{}, err
	}
	proposed := hex.EncodeToString(key[:])
	a, err := s.store.Begin(ctx, user, order, proposed, s.returnURL+"/"+strconv.FormatInt(order, 10)+"/payment")
	if err != nil {
		return View{}, err
	}
	if a.ID == proposed {
		if err = s.sync(ctx, a); err != nil {
			return View{}, err
		}
	}
	return s.View(ctx, user, order)
}
func (s *Service) View(ctx context.Context, user, order int64) (View, error) {
	view, err := s.store.View(ctx, user, order)
	view.CanPay = view.CanPay && !s.creationDisabled
	return view, err
}
func (s *Service) verify(a Attempt, p ProviderPayment) error {
	if !p.Test || p.ShopID != s.shop || p.AttemptID != a.ID || p.OrderID != strconv.FormatInt(a.OrderID, 10) ||
		p.Amount != a.Amount || p.ID == "" || (a.ProviderID != "" && p.ID != a.ProviderID) {
		return ErrProvider
	}
	return nil
}
func (s *Service) sync(ctx context.Context, a Attempt) error {
	var p ProviderPayment
	var err error
	if a.ProviderID != "" {
		p, err = s.provider.Payment(ctx, a.ProviderID)
	} else {
		// Leave margin for clock skew and requests in flight before deduplication expires.
		if time.Since(a.Created) >= 23*time.Hour {
			if err = s.store.Freeze(ctx, a.ID, false, a.Claim, a.Leased); err != nil {
				return err
			}
			return ErrManual
		}
		p, err = s.provider.Create(ctx, a)
	}
	if err != nil {
		return err
	}
	if err = s.verify(a, p); err != nil {
		return err
	}
	return s.store.Apply(ctx, a, p)
}

func (s *Service) Cancel(ctx context.Context, user, order int64) (View, error) {
	a, err := s.store.Current(ctx, user, order)
	if err != nil {
		return View{}, err
	}
	if a.ProviderID == "" {
		return View{}, ErrConflict
	}
	if a.Status == "canceled" {
		return s.View(ctx, user, order)
	}
	if a.Status != "waiting_for_capture" {
		return View{}, ErrConflict
	}
	p, err := s.provider.Payment(ctx, a.ProviderID)
	if err != nil {
		return View{}, err
	}
	if err = s.verify(a, p); err != nil {
		return View{}, err
	}
	if p.Status == "waiting_for_capture" {
		p, err = s.provider.Cancel(ctx, p.ID, "cancel-"+a.ID)
		if err != nil {
			return View{}, err
		}
		if err = s.verify(a, p); err != nil {
			return View{}, err
		}
	} else if p.Status != "canceled" {
		if err = s.store.Apply(ctx, a, p); err != nil {
			return View{}, err
		}
		return View{}, ErrConflict
	}
	if err = s.store.Apply(ctx, a, p); err != nil {
		return View{}, err
	}
	return s.View(ctx, user, order)
}

// Notify uses notification IDs as lookup hints. Only authenticated provider
// reads can supply a status. Unknown IDs can arrive before creation is mapped.
func (s *Service) Notify(ctx context.Context, event, id string) error {
	if !providerID.MatchString(id) {
		return ErrConflict
	}
	switch event {
	case "payment.succeeded", "payment.canceled", "payment.waiting_for_capture":
		return s.store.QueueNotification(ctx, id, false)
	case "refund.succeeded":
		return s.store.QueueNotification(ctx, id, true)
	default:
		return nil
	}
}

func (s *Service) Refund(ctx context.Context, order int64, key string, amount int64) error {
	if !providerID.MatchString(key) || len(key) > 48 || amount < 0 {
		return ErrConflict
	}
	r, err := s.store.BeginRefund(ctx, order, "operator-"+key, amount)
	if err != nil {
		return err
	}
	return s.finishRefund(ctx, r)
}

func (s *Service) OperatorRefund(ctx context.Context, operator, order int64, key string, amount int64) error {
	if operator <= 0 || !providerID.MatchString(key) || len(key) > 48 || amount < 0 {
		return ErrConflict
	}
	store, ok := s.store.(interface {
		BeginOperatorRefund(context.Context, int64, int64, string, int64) (Refund, error)
	})
	if !ok {
		return ErrNotFound
	}
	r, err := store.BeginOperatorRefund(ctx, operator, order, "operator-"+key, amount)
	if err != nil {
		return err
	}
	return s.finishRefund(ctx, r)
}

func (s *Service) finishRefund(ctx context.Context, r Refund) error {
	if r.Status == "succeeded" {
		return nil
	}
	if r.Status == "canceled" {
		return ErrConflict
	}
	if r.Status == "manual_review" {
		return ErrManual
	}
	return s.syncRefund(ctx, r)
}
func (s *Service) syncRefund(ctx context.Context, r Refund) error {
	a, err := s.store.ByProvider(ctx, r.ProviderPaymentID)
	if err != nil {
		return err
	}
	payment, err := s.provider.Payment(ctx, r.ProviderPaymentID)
	if err != nil {
		return err
	}
	if err = s.verify(a, payment); err != nil || payment.Status != "succeeded" {
		return ErrProvider
	}
	var result ProviderRefund
	if r.ProviderID != "" {
		result, err = s.provider.Refund(ctx, r.ProviderID)
	} else {
		if time.Since(r.Created) >= 23*time.Hour {
			if err = s.store.Freeze(ctx, r.ID, true, r.Claim, r.Leased); err != nil {
				return err
			}
			return ErrManual
		}
		result, err = s.provider.CreateRefund(ctx, r)
	}
	if err != nil {
		return err
	}
	if result.ID == "" || result.PaymentID != r.ProviderPaymentID || result.Amount != r.Amount ||
		(r.ProviderID != "" && r.ProviderID != result.ID) {
		return ErrProvider
	}
	if err = s.store.ApplyRefund(ctx, r, result); err != nil {
		return err
	}
	if result.Status == "canceled" {
		return ErrConflict
	}
	return nil
}

type RecoveryRequest struct {
	ID        int64
	Claim     int64
	PaymentID string `db:"payment_id"`
	Candidate string
	Attempt   Attempt `db:"-"`
}

func (s *Service) reconcileRecovery(ctx context.Context) error {
	store, ok := s.store.(interface {
		ClaimRecovery(context.Context) (*RecoveryRequest, error)
		FinishRecovery(context.Context, RecoveryRequest, *ProviderPayment) error
	})
	if !ok {
		return nil
	}
	request, err := store.ClaimRecovery(ctx)
	if err != nil || request == nil {
		return err
	}
	proof, err := s.VerifyRecovery(ctx, request.Attempt, request.Candidate)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return store.FinishRecovery(ctx, *request, nil)
	}
	return store.FinishRecovery(ctx, *request, &proof)
}

func (s *Service) Run(ctx context.Context, onError func(error)) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		pass, cancel := context.WithTimeout(ctx, 60*time.Second)
		if err := s.reconcileRecovery(pass); err != nil && ctx.Err() == nil {
			onError(err)
		}
		paymentsDue, refundsDue := true, true
		for i := 0; i < 8 && pass.Err() == nil && (paymentsDue || refundsDue); i++ {
			// Claim just before provider I/O so a slow request cannot lease an
			// entire tail of work this pass does not have time to process.
			if paymentsDue {
				attempts, err := s.store.Due(pass)
				paymentsDue = err == nil && len(attempts) != 0
				if paymentsDue {
					err = s.sync(pass, attempts[0])
				}
				if err != nil && ctx.Err() == nil {
					onError(err)
				}
			}
			if refundsDue && pass.Err() == nil {
				refunds, err := s.store.DueRefunds(pass)
				refundsDue = err == nil && len(refunds) != 0
				if refundsDue {
					err = s.syncRefund(pass, refunds[0])
				}
				if err != nil && ctx.Err() == nil {
					onError(err)
				}
			}
		}

		cancel()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// VerifyRecovery performs only an authenticated read. The store binds the
// resulting evidence separately and lets the ordinary worker apply the state.
func (s *Service) VerifyRecovery(ctx context.Context, a Attempt, candidate string) (ProviderPayment, error) {
	if a.Status != "manual_review" || a.ProviderID != "" || !providerID.MatchString(candidate) {
		return ProviderPayment{}, ErrConflict
	}
	p, err := s.provider.Payment(ctx, candidate)
	if err != nil {
		return ProviderPayment{}, err
	}
	if p.ID != candidate || s.verify(a, p) != nil {
		return ProviderPayment{}, ErrProvider
	}
	return p, nil
}
