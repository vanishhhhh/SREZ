package entities_test

import (
	"errors"
	"math"
	"reflect"
	"slices"
	"testing"
	"time"

	"srez/internal/entities"
)

func TestPromocodeNormalizeAndStatus(t *testing.T) {
	code, err := entities.NormalizePromoCode(" \tfirst-42\r\n")
	if err != nil || code != "FIRST-42" {
		t.Fatalf("canonical code = %q, err=%v", code, err)
	}
	for _, invalid := range []string{"abc", "-abcd", "a_bcd", "АBCD", "ＡBCD", "ab cd", "ABCD\u00a0"} {
		if _, err := entities.NormalizePromoCode(invalid); !errors.Is(err, entities.ErrInvalidValue) {
			t.Errorf("accepted %q: %v", invalid, err)
		}
	}
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	input := entities.PromoTerms{Kind: entities.PromoPercent, Value: 500, Scope: entities.PromoSelectedProducts,
		ProductIDs: []int64{40, 20}, StartsAt: now, EndsAt: now.Add(time.Hour)}
	terms, err := input.Normalize(true)
	if err != nil || !slices.Equal(terms.ProductIDs, []int64{20, 40}) || input.ProductIDs[0] != 40 {
		t.Fatalf("normalized terms=%+v original=%+v err=%v", terms, input, err)
	}
	p := entities.Promocode{Enabled: true, Terms: terms}
	for _, tc := range []struct {
		at    time.Time
		brand entities.BrandStatus
		want  string
	}{
		{now.Add(-time.Microsecond), entities.BrandActive, "scheduled"},
		{now, entities.BrandActive, "active"},
		{terms.EndsAt, entities.BrandActive, "expired"},
		{now, entities.BrandDraft, "disabled"},
		{now, entities.BrandSuspended, "disabled"},
	} {
		if got := p.Status(tc.at, tc.brand); got != tc.want {
			t.Errorf("status at %s on %s = %s want %s", tc.at, tc.brand, got, tc.want)
		}
	}
	if p.CanEnable(terms.EndsAt, entities.BrandActive) || p.CanEnable(now, entities.BrandDraft) {
		t.Fatal("enabled in expired window or draft brand")
	}
	input.ProductIDs = []int64{20, 20}
	if _, err = input.Normalize(true); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatal("duplicate product accepted", err)
	}
	input.ProductIDs = nil
	if _, err = input.Normalize(true); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatal("empty selected scope accepted on write", err)
	}
	if _, err = input.Normalize(false); err != nil {
		t.Fatal("scope emptied by catalog deletion cannot be read", err)
	}
}

func TestPromocodeDiscountCalculations(t *testing.T) {
	const brand = 7
	line := func(variant, product, amount, quantity int64) entities.PromoLine {
		return entities.PromoLine{BrandID: brand, ProductID: product, VariantID: variant, UnitPriceKopecks: amount, Quantity: quantity}
	}
	foreign := line(1, 20, math.MaxInt64, 2)
	foreign.BrandID++
	for _, tc := range []struct {
		name, kind, scope string
		value, minimum    int64
		productIDs        []int64
		lines             []entities.PromoLine
		gross             int64
		discounts         []int64
		err               error
	}{
		{name: "fixed tie by variant", kind: entities.PromoFixed, value: 2, lines: []entities.PromoLine{line(9, 20, 1, 1), line(4, 20, 1, 1), line(7, 20, 1, 1)}, gross: 3, discounts: []int64{1, 1, 0}},
		{name: "fixed weighted by quantity", kind: entities.PromoFixed, value: 5, lines: []entities.PromoLine{line(2, 20, 5, 3), line(5, 20, 5, 1)}, gross: 20, discounts: []int64{4, 1}},
		{name: "percent rounded once half up", kind: entities.PromoPercent, value: 5000, lines: []entities.PromoLine{line(2, 20, 1, 1), line(5, 20, 1, 1), line(8, 20, 1, 1)}, gross: 3, discounts: []int64{1, 1, 0}},
		{name: "eligible scope and minimum exact", kind: entities.PromoFixed, value: 150, minimum: 100, scope: entities.PromoSelectedProducts, productIDs: []int64{20}, lines: []entities.PromoLine{line(2, 20, 50, 2), line(5, 21, 200, 1), foreign}, gross: 100, discounts: []int64{100}},
		{name: "minimum excludes other products", kind: entities.PromoFixed, value: 10, minimum: 101, scope: entities.PromoSelectedProducts, productIDs: []int64{20}, lines: []entities.PromoLine{line(2, 20, 100, 1), line(5, 21, 200, 1), foreign}, err: entities.ErrPromoNotApplicable},
		{name: "no eligible", kind: entities.PromoFixed, value: 10, lines: []entities.PromoLine{foreign}, err: entities.ErrPromoNotApplicable},
		{name: "deleted selected products", kind: entities.PromoFixed, value: 10, scope: entities.PromoSelectedProducts, lines: []entities.PromoLine{line(2, 20, 10, 1)}, err: entities.ErrPromoNotApplicable},
		{name: "rounds to zero", kind: entities.PromoPercent, value: 4999, lines: []entities.PromoLine{line(2, 20, 1, 1)}, err: entities.ErrPromoNotApplicable},
		{name: "full percent 128-bit product", kind: entities.PromoPercent, value: 10000, lines: []entities.PromoLine{line(2, 20, math.MaxInt64-1, 1), line(5, 20, 1, 1)}, gross: math.MaxInt64, discounts: []int64{math.MaxInt64 - 1, 1}},
		{name: "half percent 128-bit product", kind: entities.PromoPercent, value: 5000, lines: []entities.PromoLine{line(2, 20, math.MaxInt64, 1)}, gross: math.MaxInt64, discounts: []int64{math.MaxInt64/2 + 1}},
		{name: "fixed 128-bit product", kind: entities.PromoFixed, value: math.MaxInt64 - 1, lines: []entities.PromoLine{line(2, 20, math.MaxInt64-2, 1), line(5, 20, 2, 1)}, gross: math.MaxInt64, discounts: []int64{math.MaxInt64 - 3, 2}},
		{name: "line overflow", kind: entities.PromoFixed, value: 1, lines: []entities.PromoLine{line(2, 20, math.MaxInt64, 2)}, err: entities.ErrMoneyOverflow},
		{name: "sum overflow", kind: entities.PromoFixed, value: 1, lines: []entities.PromoLine{line(2, 20, math.MaxInt64, 1), line(5, 20, 1, 1)}, err: entities.ErrMoneyOverflow},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scope := tc.scope
			if scope == "" {
				scope = entities.PromoAllProducts
			}
			terms := entities.PromoTerms{Kind: tc.kind, Value: tc.value, Scope: scope, ProductIDs: tc.productIDs, MinEligibleKopecks: tc.minimum}
			got, err := entities.CalculatePromoDiscount(brand, terms, tc.lines)
			if !errors.Is(err, tc.err) {
				t.Fatalf("err=%v want %v", err, tc.err)
			}
			if err != nil {
				return
			}
			if got.GrossKopecks != tc.gross || len(got.Lines) != len(tc.discounts) {
				t.Fatalf("unexpected result %+v", got)
			}
			var discount, net int64
			for i, line := range got.Lines {
				if line.DiscountKopecks != tc.discounts[i] || line.NetKopecks < 0 ||
					line.GrossKopecks != line.NetKopecks+line.DiscountKopecks {
					t.Fatalf("line %d %+v, want discount %d", i, line, tc.discounts[i])
				}
				discount += line.DiscountKopecks
				net += line.NetKopecks
			}
			if got.DiscountKopecks != discount || got.NetKopecks != net || got.GrossKopecks != net+discount {
				t.Fatalf("inconsistent result %+v", got)
			}
			reversed := slices.Clone(tc.lines)
			slices.Reverse(reversed)
			repeat, err := entities.CalculatePromoDiscount(brand, terms, reversed)
			if err != nil || !reflect.DeepEqual(got, repeat) {
				t.Fatalf("permutation changed result: %+v vs %+v, %v", got, repeat, err)
			}
		})
	}
}
