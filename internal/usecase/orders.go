package usecase

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"time"

	"srez/internal/entities"
)

var ErrEmptyCart = errors.New("cart is empty")
var ErrInventoryConflict = errors.New("inventory update conflict")

type DueOrder struct{ ID, UserID int64 }

var ErrDeliveryRequired = errors.New("delivery address required")
var ErrDeliveryInvalid = errors.New("invalid delivery address")

type CheckoutTx interface {
	SaveDelivery(context.Context, int64, entities.Delivery) error
	LockCatalog(context.Context) error
	Lines(context.Context) ([]CartLine, error)
	Purchase(context.Context, entities.Order) (*entities.Order, error)
}
type OrderRepository interface {
	WithinCheckout(context.Context, int64, func(CheckoutTx) error) error
	ListOrders(context.Context, int64) ([]entities.Order, error)
	FindOrder(context.Context, int64, int64) (*entities.Order, error)
	WithinOrder(context.Context, int64, int64, func(*entities.Order) error) (*entities.Order, error)
	DueOrders(context.Context, time.Time, int) ([]DueOrder, error)
}
type Orders struct {
	repo            OrderRepository
	requireDelivery bool
	quoteKey        []byte
}

func NewOrders(repo OrderRepository) *Orders { return &Orders{repo: repo} }
func (o *Orders) RequireDelivery()           { o.requireDelivery = true }

func (o *Orders) Checkout(ctx context.Context, uid int64) (*entities.Order, error) {
	return o.CheckoutWithDelivery(ctx, uid, nil)
}

func (o *Orders) CheckoutWithDelivery(ctx context.Context, uid int64, delivery *entities.Delivery) (*entities.Order, error) {
	return o.checkout(ctx, uid, delivery, "", "")
}

func (o *Orders) CheckoutWithQuote(ctx context.Context, uid int64, delivery *entities.Delivery, token, key string) (*entities.Order, error) {
	if len(o.quoteKey) == 0 {
		return nil, ErrPromoCheckoutDisabled
	}
	if len(token) < 1 || len(token) > 150 || !promoRequestKey.MatchString(key) {
		return nil, entities.ErrInvalidValue
	}
	return o.checkout(ctx, uid, delivery, token, key)
}

func (o *Orders) checkout(ctx context.Context, uid int64, delivery *entities.Delivery, token, key string) (*entities.Order, error) {
	var snapshot entities.Delivery
	if delivery == nil && o.requireDelivery {
		return nil, ErrDeliveryRequired
	}
	if delivery != nil {
		var err error
		snapshot, err = delivery.Normalize()
		if err != nil {
			return nil, ErrDeliveryInvalid
		}
	}
	if err := buyerID(uid); err != nil {
		return nil, err
	}
	var saved *entities.Order
	var replay int64
	var hash [32]byte
	if key != "" {
		body, err := json.Marshal(struct {
			Delivery *entities.Delivery
			Quote    string
		}{Quote: token, Delivery: normalizedDelivery(delivery, snapshot)})
		if err != nil {
			return nil, err
		}
		hash = sha256.Sum256(body)
	}
	err := o.repo.WithinCheckout(ctx, uid, func(tx CheckoutTx) error {
		commerce, supportsCommerce := tx.(CommerceTx)
		if key != "" {
			if !supportsCommerce {
				return ErrPromoCheckoutDisabled
			}
			var err error
			replay, err = commerce.CheckoutReplay(ctx, key, hash)
			if err != nil || replay != 0 {
				return err
			}
		}
		if err := guardPromoOperation(ctx, tx, uid, key); err != nil {
			return err
		}
		if err := tx.LockCatalog(ctx); err != nil {
			return err
		}
		var cart *Cart
		var q *Quote
		now := time.Now().UTC()
		if key != "" {
			var err error
			q, _, now, err = o.calculateQuote(ctx, commerce, uid, "", 0)
			if err != nil {
				return err
			}
			ok, err := o.quoteMatches(uid, token, now, q)
			if err != nil {
				return err
			}
			if !ok || q.Block != "" {
				return &QuoteChanged{Quote: q}
			}
			if len(q.Promotions) > 0 {
				allowed, err := commerce.PromoCheckoutAllowed(ctx)
				if err != nil {
					return err
				}
				if !allowed {
					return ErrPromoCheckoutDisabled
				}
			}
			cart = q.Cart
		} else {
			if guard, ok := tx.(interface{ GuardLegacyCheckout(context.Context) error }); ok {
				if err := guard.GuardLegacyCheckout(ctx); err != nil {
					return err
				}
			}
			lines, err := tx.Lines(ctx)
			if err != nil {
				return err
			}
			cart, err = CalculateCart(lines)
			if err != nil {
				return err
			}
		}
		if len(cart.Items) == 0 {
			return ErrEmptyCart
		}
		snapshots := make([]entities.OrderLineState, 0, len(cart.Items))
		for _, line := range cart.Items {
			switch line.Availability {
			case "unavailable":
				return ErrCartUnavailable
			case "insufficient_stock":
				return ErrInsufficientStock
			}
			p := line.Product
			discount := int64(0)
			if q != nil {
				discount = q.Discounts[p.VariantID]
			}
			snapshots = append(snapshots, entities.OrderLineState{DiscountKopecks: discount, ProductVariantID: p.VariantID, ProductID: p.ProductID, BrandID: p.BrandID, BrandName: p.BrandName, ProductName: p.Name, Color: p.Color, Size: p.Size, Quantity: line.Quantity, UnitPriceKopecks: p.UnitPriceKopecks})
		}
		order, err := entities.NewOrder(uid, snapshots, now)
		if err != nil {
			return err
		}
		saved, err = tx.Purchase(ctx, *order)
		if err != nil {
			return err
		}
		if delivery != nil {
			if err := tx.SaveDelivery(ctx, saved.ID(), snapshot); err != nil {
				return err
			}
		}
		if q != nil {
			if err := commerce.ReservePromotions(ctx, saved.ID(), q.Promotions, now); err != nil {
				return err
			}
			return commerce.RecordCheckout(ctx, key, hash, saved.ID())
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if replay != 0 {
		return o.Get(ctx, uid, replay)
	}
	return saved, nil
}

func normalizedDelivery(original *entities.Delivery, normalized entities.Delivery) *entities.Delivery {
	if original == nil {
		return nil
	}
	return &normalized
}
func (o *Orders) List(ctx context.Context, uid int64) ([]entities.Order, error) {
	if err := buyerID(uid); err != nil {
		return nil, err
	}
	return o.repo.ListOrders(ctx, uid)
}
func (o *Orders) Get(ctx context.Context, uid, id int64) (*entities.Order, error) {
	if uid <= 0 || id <= 0 {
		return nil, entities.ErrInvalidValue
	}
	order, err := o.repo.FindOrder(ctx, uid, id)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, ErrResourceHidden
	}
	return order, nil
}

func (o *Orders) Cancel(ctx context.Context, uid, id int64) (*entities.Order, error) {
	return o.CancelWithPricingVersion(ctx, uid, id, true)
}

func (o *Orders) CancelWithPricingVersion(ctx context.Context, uid, id int64, v2 bool) (*entities.Order, error) {
	if uid <= 0 || id <= 0 {
		return nil, entities.ErrInvalidValue
	}
	return o.repo.WithinOrder(ctx, uid, id, func(order *entities.Order) error {
		if !v2 && order.DiscountKopecks() != 0 {
			return ErrPricingVersion
		}
		return order.Cancel(time.Now().UTC().Truncate(time.Microsecond))
	})
}

// Expiry is a trusted server task, not an HTTP operation taking client time.
// Process orders in separate transactions so one corrupt inventory row does
// not roll back successful releases of other buyers' reservations.
func (o *Orders) Expire(ctx context.Context, now time.Time, limit int) (int, error) {
	if now.IsZero() || limit < 1 || limit > 100 {
		return 0, entities.ErrInvalidValue
	}
	refs, err := o.repo.DueOrders(ctx, now, limit)
	if err != nil {
		return 0, err
	}
	done := 0
	var first error
	for _, ref := range refs {
		if err := ctx.Err(); err != nil {
			return done, err
		}
		changed := false
		_, err := o.repo.WithinOrder(ctx, ref.UserID, ref.ID, func(order *entities.Order) error {
			if order.Status() != "unpaid" || now.Before(order.CancelBefore()) {
				return nil
			}
			if err := order.Expire(now.UTC().Truncate(time.Microsecond)); err != nil {
				return err
			}
			changed = true
			return nil
		})
		if err != nil {
			if first == nil {
				first = err
			}
			continue
		}
		if changed {
			done++
		}
	}
	return done, first
}

// RunReservationExpiry performs a pass immediately and then every interval.
// Each pass is bounded; multiple app instances safely share the same row locks.
func (o *Orders) RunReservationExpiry(ctx context.Context, interval time.Duration, onError func(error)) {
	if interval <= 0 {
		interval = 5 * time.Second
	}
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		pass, cancel := context.WithTimeout(ctx, 10*time.Second)
		for {
			n, err := o.Expire(pass, time.Now().UTC(), 100)
			if err != nil {
				if onError != nil && ctx.Err() == nil {
					onError(err)
				}
				break
			}
			if n < 100 {
				break
			}
		}
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
