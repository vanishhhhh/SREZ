package usecase

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"srez/internal/entities"
)

var (
	ErrPromoUnavailable      = errors.New("promocode unavailable")
	ErrPromoReplacement      = errors.New("promocode replacement requires confirmation")
	ErrPromoBudget           = errors.New("promocode rate limit")
	ErrPricingVersion        = errors.New("cart_pricing_version_required")
	ErrFirstPurchasePending  = errors.New("first purchase order already pending")
	ErrPromoCheckoutDisabled = errors.New("promocode checkout unavailable")
)

type CartPromotion struct {
	BrandName             string
	ID, BrandID, Revision int64
	Code                  string
	Terms                 entities.PromoTerms
	Active                bool
}
type PromoHistory struct {
	Global, Buyer    int64
	Prior, FirstHeld bool
}
type PromoQuoteTx interface {
	Lines(context.Context) ([]CartLine, error)
	PromoClock(context.Context) (time.Time, error)
	CartPromotions(context.Context, string, []int64) ([]CartPromotion, error)
	PromoHistory(context.Context, int64, int64) (PromoHistory, error)
	PromoCheckoutAllowed(context.Context) (bool, error)
}
type CommerceTx interface {
	CheckoutTx
	PromoQuoteTx
	SetCartPromotion(context.Context, int64, int64) error
	CheckoutReplay(context.Context, string, [32]byte) (int64, error)
	RecordCheckout(context.Context, string, [32]byte, int64) error
	ReservePromotions(context.Context, int64, []QuotePromotion, time.Time) error
}
type commerceRepository interface {
	WithinPromoPreview(context.Context, int64, func(PromoQuoteTx) error) error
	ReservePromoAttempt(context.Context, string, string) (bool, error)
	OrderPromotionCodes(context.Context, int64, int64) (map[int64]map[int64]string, error)
}
type QuotePromotion struct {
	BrandName string              `json:"-"`
	ID        int64               `json:"id"`
	BrandID   int64               `json:"brand_id"`
	Revision  int64               `json:"revision"`
	Code      string              `json:"code"`
	Reason    string              `json:"reason,omitempty"`
	Terms     entities.PromoTerms `json:"-"`
	Eligible  int64               `json:"-"`
	Discount  int64               `json:"-"`
}
type Quote struct {
	Cart       *Cart
	Promotions []QuotePromotion
	Discounts  map[int64]int64 // Variant ID.
	Discount   int64
	Block      string
	Token      string
}
type QuoteChanged struct{ Quote *Quote }

func (*QuoteChanged) Error() string { return "quote_changed" }

func (o *Orders) ConfigureCommerce(key []byte) { o.quoteKey = slices.Clone(key) }

func (o *Orders) promoDigest(purpose string, data []byte) []byte {
	h := hmac.New(sha256.New, o.quoteKey)
	h.Write([]byte("srez/commerce-promocodes/" + purpose + "\x00"))
	h.Write(data)
	return h.Sum(nil)
}
func quoteDigest(q *Quote) ([32]byte, error) {
	// Exclude catalog presentation and raw stock quantities, which do not change
	// the conditions the buyer confirms.
	type line struct {
		ID, Variant, Product, Brand, Quantity, Unit, Discount int64
		Availability                                          string
	}
	lines := make([]line, 0, len(q.Cart.Items))
	for _, item := range q.Cart.Items {
		entry := line{ID: item.ID, Quantity: item.Quantity, Availability: item.Availability}
		if item.VariantID != nil {
			entry.Variant = *item.VariantID
		}
		if p := item.Product; p != nil {
			entry.Product, entry.Brand, entry.Unit = p.ProductID, p.BrandID, p.UnitPriceKopecks
			entry.Discount = q.Discounts[p.VariantID]
		}
		lines = append(lines, entry)
	}
	body, err := json.Marshal(struct {
		Currency        string
		Lines           []line
		Promotions      []QuotePromotion
		Gross, Discount int64
		Block           string
	}{"RUB", lines, q.Promotions, q.Cart.TotalKopecks, q.Discount, q.Block})
	return sha256.Sum256(body), err
}
func (o *Orders) quoteToken(uid int64, expiry int64, hash [32]byte) string {
	raw := fmt.Sprintf("%d.%x", expiry, hash)
	sig := o.promoDigest("quote-v1", fmt.Appendf(nil, "%d:%s", uid, raw))
	return raw + "." + base64.RawURLEncoding.EncodeToString(sig)
}
func (o *Orders) quoteMatches(uid int64, token string, now time.Time, q *Quote) (bool, error) {
	date, _, ok := strings.Cut(token, ".")
	expiry, err := strconv.ParseInt(date, 10, 64)
	if !ok || err != nil || expiry <= now.Unix() {
		return false, nil
	}
	hash, err := quoteDigest(q)
	if err != nil {
		return false, err
	}
	return hmac.Equal([]byte(token), []byte(o.quoteToken(uid, expiry, hash))), nil
}

func (o *Orders) calculateQuote(ctx context.Context, tx PromoQuoteTx, uid int64, code string, replace int64) (*Quote, *CartPromotion, time.Time, error) {
	now, err := tx.PromoClock(ctx)
	if err != nil {
		return nil, nil, now, err
	}
	lines, err := tx.Lines(ctx)
	if err != nil {
		return nil, nil, now, err
	}
	cart, err := CalculateCart(lines)
	if err != nil {
		return nil, nil, now, err
	}
	q := &Quote{Cart: cart, Promotions: []QuotePromotion{}, Discounts: map[int64]int64{}}
	grouped := map[int64][]entities.PromoLine{}
	var brands []int64
	for _, line := range cart.Items {
		if line.Availability != "available" {
			q.Block = "cart_unavailable"
		}
		if line.Product == nil {
			continue
		}
		p := line.Product
		if _, ok := grouped[p.BrandID]; !ok {
			brands = append(brands, p.BrandID)
			grouped[p.BrandID] = nil
		}
		if line.Availability == "available" {
			grouped[p.BrandID] = append(grouped[p.BrandID], entities.PromoLine{BrandID: p.BrandID, ProductID: p.ProductID, VariantID: p.VariantID, UnitPriceKopecks: p.UnitPriceKopecks, Quantity: line.Quantity})
		}
	}
	selections, err := tx.CartPromotions(ctx, "", nil)
	if err != nil {
		return nil, nil, now, err
	}
	var candidate *CartPromotion
	if code != "" {
		if allowed, err := tx.PromoCheckoutAllowed(ctx); err != nil {
			return nil, nil, now, err
		} else if !allowed {
			return nil, nil, now, ErrPromoCheckoutDisabled
		}
		matched, err := tx.CartPromotions(ctx, code, brands)
		if err != nil {
			return nil, nil, now, err
		}
		if len(matched) != 1 {
			return nil, nil, now, ErrPromoUnavailable
		}
		candidate = &matched[0]
		prior := int64(0)
		for i, s := range selections {
			if s.BrandID == candidate.BrandID {
				prior = s.ID
				selections[i] = *candidate
				break
			}
		}
		if prior == 0 {
			selections = append(selections, *candidate)
		}
		if prior != candidate.ID && replace != prior {
			replace = -1
		}
	}
	slices.SortFunc(selections, func(a, b CartPromotion) int {
		if a.BrandID < b.BrandID {
			return -1
		}
		if a.BrandID > b.BrandID {
			return 1
		}
		return 0
	})
	for _, p := range selections {
		item := QuotePromotion{BrandName: p.BrandName, ID: p.ID, BrandID: p.BrandID, Revision: p.Revision, Code: p.Code, Terms: p.Terms}
		switch {
		case !p.Active:
			item.Reason = "inactive"
		case now.Before(p.Terms.StartsAt):
			item.Reason = "not_started"
		case !now.Before(p.Terms.EndsAt):
			item.Reason = "expired"
		default:
			history, err := tx.PromoHistory(ctx, p.ID, p.BrandID)
			if err != nil {
				return nil, nil, now, err
			}
			switch {
			case p.Terms.TotalLimit != nil && history.Global >= *p.Terms.TotalLimit,
				p.Terms.BuyerLimit != nil && history.Buyer >= *p.Terms.BuyerLimit:
				item.Reason = "limit_reached"
			case p.Terms.FirstPurchaseOnly && history.Prior, history.FirstHeld:
				item.Reason = "first_purchase_unavailable"
			default:
				discount, err := entities.CalculatePromoDiscount(p.BrandID, p.Terms, grouped[p.BrandID])
				if errors.Is(err, entities.ErrPromoNotApplicable) {
					var eligible int64
					for _, line := range grouped[p.BrandID] {
						if p.Terms.Scope == entities.PromoAllProducts || slices.Contains(p.Terms.ProductIDs, line.ProductID) {
							// CalculateCart already bounded the merchandise gross.
							eligible += line.UnitPriceKopecks * line.Quantity
						}
					}
					item.Eligible = eligible
					switch {
					case eligible == 0:
						item.Reason = "no_eligible_items"
					case eligible < p.Terms.MinEligibleKopecks:
						item.Reason = "minimum_not_met"
					default:
						item.Reason = "discount_rounds_to_zero"
					}
				} else if err != nil {
					return nil, nil, now, err
				} else {
					item.Eligible, item.Discount = discount.GrossKopecks, discount.DiscountKopecks
					for _, line := range discount.Lines {
						q.Discounts[line.VariantID] = line.DiscountKopecks
					}
					q.Discount += discount.DiscountKopecks
				}
			}
		}
		if item.Reason != "" {
			if candidate != nil && candidate.ID == p.ID {
				return nil, nil, now, ErrPromoUnavailable
			}
			if q.Block == "" {
				q.Block = "promocode_unavailable"
			}
		}
		q.Promotions = append(q.Promotions, item)
	}
	if candidate != nil && replace < 0 {
		return nil, nil, now, ErrPromoReplacement
	}
	for _, brand := range brands {
		history, err := tx.PromoHistory(ctx, 0, brand)
		if err != nil {
			return nil, nil, now, err
		}
		if history.FirstHeld {
			q.Block = "first_purchase_pending"
		}
	}
	net := q.Cart.TotalKopecks - q.Discount
	if q.Block == "" && (net > 1<<53-1 || (len(q.Promotions) > 0 && net < 100)) {
		q.Block = "payment_amount_out_of_range"
	}
	hash, err := quoteDigest(q)
	if err != nil {
		return nil, nil, now, err
	}
	q.Token = o.quoteToken(uid, now.Add(5*time.Minute).Unix(), hash)
	return q, candidate, now, nil
}
func (o *Orders) QuoteCart(ctx context.Context, uid int64) (result *Quote, err error) {
	repo, ok := o.repo.(commerceRepository)
	if !ok || len(o.quoteKey) == 0 {
		return nil, ErrPromoCheckoutDisabled
	}
	if err = buyerID(uid); err != nil {
		return nil, err
	}
	err = repo.WithinPromoPreview(ctx, uid, func(tx PromoQuoteTx) error {
		result, _, _, err = o.calculateQuote(ctx, tx, uid, "", 0)
		return err
	})
	return
}
func (o *Orders) ChoosePromotion(ctx context.Context, uid int64, ip, code string, replace, remove int64) (result *Quote, err error) {
	repo, ok := o.repo.(commerceRepository)
	if !ok || len(o.quoteKey) == 0 {
		return nil, ErrPromoCheckoutDisabled
	}
	if err = buyerID(uid); err != nil {
		return nil, err
	}
	if remove == 0 {
		allowed, e := repo.ReservePromoAttempt(ctx, strconv.FormatInt(uid, 10), fmt.Sprintf("%x", o.promoDigest("rate-ip", []byte(ip))))
		if e != nil {
			return nil, e
		}
		if !allowed {
			return nil, ErrPromoBudget
		}
		code, e = entities.NormalizePromoCode(code)
		if e != nil {
			return nil, ErrPromoUnavailable
		}
	}
	err = o.repo.WithinCheckout(ctx, uid, func(base CheckoutTx) error {
		tx, ok := base.(CommerceTx)
		if !ok {
			return ErrPromoCheckoutDisabled
		}
		if e := tx.LockCatalog(ctx); e != nil {
			return e
		}
		if remove != 0 {
			if e := tx.SetCartPromotion(ctx, remove, 0); e != nil {
				return e
			}
		}
		var candidate *CartPromotion
		result, candidate, _, err = o.calculateQuote(ctx, tx, uid, code, replace)
		if err == nil && candidate != nil {
			err = tx.SetCartPromotion(ctx, candidate.BrandID, candidate.ID)
		}
		return err
	})
	return
}

func (o *Orders) PromotionCodes(ctx context.Context, uid, orderID int64) (map[int64]map[int64]string, error) {
	repo, ok := o.repo.(commerceRepository)
	if !ok {
		return nil, ErrPromoCheckoutDisabled
	}
	return repo.OrderPromotionCodes(ctx, uid, orderID)
}
