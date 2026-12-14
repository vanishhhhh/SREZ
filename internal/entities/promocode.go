package entities

import (
	"slices"
	"strings"
	"time"
)

const (
	PromoPercent          = "percent"
	PromoFixed            = "fixed"
	PromoAllProducts      = "all_products"
	PromoSelectedProducts = "selected_products"
	MaxPromoProducts      = 200
	maxPromoBasisPoints   = 10_000
)

type PromoTerms struct {
	Kind                   string
	Value                  int64 // Basis points for percent, kopecks for fixed.
	Scope                  string
	ProductIDs             []int64
	StartsAt, EndsAt       time.Time
	TotalLimit, BuyerLimit *int64
	MinEligibleKopecks     int64
	FirstPurchaseOnly      bool
}

type Promocode struct {
	ID, BrandID, CreatedBy, Revision int64
	Code, Name                       string
	Terms                            PromoTerms
	Enabled                          bool
	CreatedAt, UpdatedAt             time.Time
	TermsLockedAt                    *time.Time
}

func NormalizePromoCode(code string) (string, error) {
	code = strings.Trim(code, " \t\r\n")
	if len(code) < 4 || len(code) > 32 {
		return "", invalid("promocode.code")
	}
	for i, char := range []byte(code) {
		if !(char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z' || char >= '0' && char <= '9' || char == '-' && i > 0) {
			return "", invalid("promocode.code")
		}
	}
	return strings.ToUpper(code), nil
}

func NormalizePromoName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if !validText(name, 1, 120) || strings.ContainsRune(name, 0) {
		return "", invalid("promocode.name")
	}
	return name, nil
}

func (t PromoTerms) validateDiscount() error {
	if t.MinEligibleKopecks < 0 || t.Value <= 0 ||
		(t.Kind != PromoPercent && t.Kind != PromoFixed) ||
		(t.Kind == PromoPercent && t.Value > maxPromoBasisPoints) {
		return invalid("promocode.discount")
	}
	return nil
}

// Normalize validates mutable terms. A live selected scope may be empty when
// its final product has been deleted, but an explicitly written selection may not.
func (t PromoTerms) Normalize(requireSelection bool) (PromoTerms, error) {
	if err := t.validateDiscount(); err != nil {
		return PromoTerms{}, err
	}
	t.StartsAt = t.StartsAt.UTC().Truncate(time.Microsecond)
	t.EndsAt = t.EndsAt.UTC().Truncate(time.Microsecond)
	if t.StartsAt.IsZero() || !t.StartsAt.Before(t.EndsAt) || t.StartsAt.Year() < 1 || t.EndsAt.Year() > 9999 {
		return PromoTerms{}, invalid("promocode.window")
	}
	if t.TotalLimit != nil && *t.TotalLimit <= 0 || t.BuyerLimit != nil && *t.BuyerLimit <= 0 ||
		t.TotalLimit != nil && t.BuyerLimit != nil && *t.BuyerLimit > *t.TotalLimit {
		return PromoTerms{}, invalid("promocode.limits")
	}
	switch t.Scope {
	case PromoAllProducts:
		if len(t.ProductIDs) != 0 {
			return PromoTerms{}, invalid("promocode.products")
		}
	case PromoSelectedProducts:
		if (requireSelection && len(t.ProductIDs) == 0) || len(t.ProductIDs) > MaxPromoProducts {
			return PromoTerms{}, invalid("promocode.products")
		}
	default:
		return PromoTerms{}, invalid("promocode.scope")
	}
	t.ProductIDs = slices.Clone(t.ProductIDs)
	slices.Sort(t.ProductIDs)
	for i, id := range t.ProductIDs {
		if id <= 0 || (i > 0 && id == t.ProductIDs[i-1]) {
			return PromoTerms{}, invalid("promocode.products")
		}
	}
	return t, nil
}

func (p Promocode) Status(now time.Time, brand BrandStatus) string {
	switch {
	case !p.Enabled || brand != BrandActive:
		return "disabled"
	case !now.Before(p.Terms.EndsAt):
		return "expired"
	case now.Before(p.Terms.StartsAt):
		return "scheduled"
	default:
		return "active"
	}
}

func (p Promocode) CanEnable(now time.Time, brand BrandStatus) bool {
	return brand == BrandActive && now.Before(p.Terms.EndsAt) &&
		(p.Terms.Scope == PromoAllProducts || len(p.Terms.ProductIDs) > 0)
}
