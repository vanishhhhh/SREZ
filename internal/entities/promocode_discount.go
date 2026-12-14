package entities

import (
	"errors"
	"math/bits"
	"sort"
)

var ErrPromoNotApplicable = errors.New("promocode has no applicable discount")

// PromoLine describes a purchasable merchandise line from the catalog. Callers
// supply availability and campaign eligibility outside this money calculation.
type PromoLine struct {
	BrandID, ProductID, VariantID int64
	UnitPriceKopecks, Quantity    int64
}

type PromoLineDiscount struct {
	VariantID                                 int64
	GrossKopecks, DiscountKopecks, NetKopecks int64
}

type PromoDiscount struct {
	GrossKopecks, DiscountKopecks, NetKopecks int64
	Lines                                     []PromoLineDiscount
}

type promoAllocation struct {
	index     int
	remainder uint64
}

// promoMulDiv uses a 128-bit product. Callers bound the multiplier by the
// divisor, so the quotient fits within the nonnegative int64 input.
func promoMulDiv(value, multiplier, divisor int64) (int64, uint64) {
	hi, lo := bits.Mul64(uint64(value), uint64(multiplier))
	q, remainder := bits.Div64(hi, lo, uint64(divisor))
	return int64(q), remainder
}

func CalculatePromoDiscount(brandID int64, terms PromoTerms, lines []PromoLine) (PromoDiscount, error) {
	var result PromoDiscount
	if brandID <= 0 {
		return result, invalid("promocode.brand")
	}
	if err := terms.validateDiscount(); err != nil {
		return result, err
	}
	if terms.Scope != PromoAllProducts && terms.Scope != PromoSelectedProducts {
		return result, invalid("promocode.scope")
	}
	selected := make(map[int64]bool, len(terms.ProductIDs))
	for _, id := range terms.ProductIDs {
		selected[id] = true
	}

	seen := make(map[int64]bool)
	for _, line := range lines {
		if line.BrandID != brandID || (terms.Scope == PromoSelectedProducts && !selected[line.ProductID]) {
			continue
		}
		if line.VariantID <= 0 || line.ProductID <= 0 || line.UnitPriceKopecks <= 0 || seen[line.VariantID] {
			return PromoDiscount{}, invalid("promocode.line")
		}
		seen[line.VariantID] = true
		if err := ValidateCartQuantity(line.Quantity); err != nil {
			return PromoDiscount{}, err
		}
		gross, err := LineTotal(line.UnitPriceKopecks, line.Quantity)
		if err != nil {
			return PromoDiscount{}, err
		}
		result.GrossKopecks, err = AddMoney(result.GrossKopecks, gross)
		if err != nil {
			return PromoDiscount{}, err
		}
		result.Lines = append(result.Lines, PromoLineDiscount{VariantID: line.VariantID, GrossKopecks: gross})
	}
	gross := result.GrossKopecks
	if gross == 0 || gross < terms.MinEligibleKopecks {
		return PromoDiscount{}, ErrPromoNotApplicable
	}

	discount := min(terms.Value, gross)
	if terms.Kind == PromoPercent {
		quotient, remainder := promoMulDiv(gross, terms.Value, maxPromoBasisPoints)
		discount = quotient
		if remainder >= maxPromoBasisPoints/2 {
			discount++
		}
	}
	if discount == 0 {
		return PromoDiscount{}, ErrPromoNotApplicable
	}

	sort.Slice(result.Lines, func(i, j int) bool { return result.Lines[i].VariantID < result.Lines[j].VariantID })
	allocations := make([]promoAllocation, len(result.Lines))
	left := discount
	for i, line := range result.Lines {
		amount, remainder := promoMulDiv(discount, line.GrossKopecks, gross)
		allocations[i] = promoAllocation{index: i, remainder: remainder}
		result.Lines[i].DiscountKopecks = amount
		left -= amount
	}
	// The lines are in variant order. Stable sorting preserves that tie-breaker.
	sort.SliceStable(allocations, func(i, j int) bool { return allocations[i].remainder > allocations[j].remainder })
	for _, allocation := range allocations[:int(left)] {
		result.Lines[allocation.index].DiscountKopecks++
	}
	for i := range result.Lines {
		line := &result.Lines[i]
		line.NetKopecks = line.GrossKopecks - line.DiscountKopecks
	}
	result.DiscountKopecks = discount
	result.NetKopecks = gross - discount
	return result, nil
}
