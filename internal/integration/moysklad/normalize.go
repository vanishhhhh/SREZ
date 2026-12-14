package moysklad

import (
	"bytes"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"srez/internal/integration"
)

type reference struct {
	Meta struct{ Href, Type string }
}

func (r reference) id(path, kind string) integration.ExternalID {
	id, ok := strings.CutPrefix(r.Meta.Href, "https://"+host+basePath+path)
	if !ok || !uuid(id) || r.Meta.Type != kind {
		return ""
	}
	return integration.ExternalID(id)
}

type salePrice struct {
	Value     json.RawMessage
	Currency  reference
	PriceType struct{ ID integration.ExternalID }
}

type catalogRow struct {
	ID              integration.ExternalID
	AccountID       integration.AccountID
	Name            string
	Description     string
	Article         string
	Archived        *bool
	Updated         string
	Product         reference
	SalePrices      []salePrice
	Characteristics []integration.Attribute
}

var providerZone = time.FixedZone("MSK", 3*60*60)

func (r catalogRow) updatedAt(cfg integration.ConnectionConfig) (time.Time, error) {
	if !uuid(r.AccountID) || !requiredText(r.Name, 255) ||
		!optionalText(r.Description, 4096) || !optionalText(r.Article, 255) {
		return time.Time{}, failure(integration.InvalidResponse)
	}
	if r.AccountID != cfg.ExpectedAccount {
		return time.Time{}, failure(integration.AccountMismatch)
	}
	updated, err := time.ParseInLocation("2006-01-02 15:04:05", r.Updated, providerZone)
	if err != nil {
		return time.Time{}, failure(integration.InvalidResponse)
	}
	return updated.UTC(), nil
}

func (r catalogRow) product(cfg integration.ConnectionConfig, observedAt time.Time) (integration.Product, error) {
	updated, err := r.updatedAt(cfg)
	if err != nil {
		return integration.Product{}, err
	}
	return integration.Product{
		ID: r.ID, Name: r.Name, Description: r.Description, SKU: r.Article,
		Archived: *r.Archived, UpdatedAt: updated, ObservedAt: observedAt,
		Price: normalizePrice(r.SalePrices, cfg, integration.ProductPrice),
	}, nil
}

func (r catalogRow) offer(cfg integration.ConnectionConfig, observedAt time.Time) (integration.Offer, error) {
	updated, err := r.updatedAt(cfg)
	if err != nil {
		return integration.Offer{}, err
	}
	parent := r.Product.id(productsPath+"/", "product")
	if parent == "" || r.Characteristics == nil {
		return integration.Offer{}, failure(integration.InvalidResponse)
	}
	if len(r.Characteristics) > 64 {
		return integration.Offer{}, failure(integration.ResourceLimitExceeded)
	}
	attributes := make([]integration.Attribute, 0, len(r.Characteristics))
	for _, attribute := range r.Characteristics {
		if !uuid(attribute.ID) || !requiredText(attribute.Name, 255) ||
			!optionalText(attribute.Value, 255) {
			return integration.Offer{}, failure(integration.InvalidResponse)
		}
		attributes = append(attributes, attribute)
	}
	slices.SortFunc(attributes, func(a, b integration.Attribute) int {
		if order := strings.Compare(string(a.ID), string(b.ID)); order != 0 {
			return order
		}
		if order := strings.Compare(a.Name, b.Name); order != 0 {
			return order
		}
		return strings.Compare(a.Value, b.Value)
	})
	attributes = slices.Compact(attributes)
	return integration.Offer{
		ID: r.ID, ParentID: parent, Kind: integration.Variant, SKU: r.Article,
		Name: r.Name, Description: r.Description, Attributes: attributes,
		Color:    characteristic(attributes, "color", "colour", "цвет"),
		Size:     characteristic(attributes, "size", "размер"),
		Archived: *r.Archived, UpdatedAt: updated, ObservedAt: observedAt,
		Price: normalizePrice(r.SalePrices, cfg, integration.PriceOriginUnknown),
	}, nil
}

func characteristic(attributes []integration.Attribute, names ...string) string {
	var value string
	for _, attribute := range attributes {
		if !slices.Contains(names, strings.ToLower(strings.TrimSpace(attribute.Name))) || attribute.Value == "" {
			continue
		}
		if value != "" && value != attribute.Value {
			return ""
		}
		value = attribute.Value
	}
	return value
}

func requiredText(s string, size int) bool {
	return strings.TrimSpace(s) != "" && optionalText(s, size)
}

func optionalText(s string, size int) bool {
	return utf8.RuneCountInString(s) <= size &&
		strings.IndexFunc(s, func(r rune) bool {
			return unicode.IsControl(r) && r != '\r' && r != '\n' && r != '\t'
		}) < 0
}

func normalizePrice(prices []salePrice, cfg integration.ConnectionConfig, origin integration.PriceOrigin) integration.Price {
	result := integration.Price{TypeID: cfg.PriceType, State: integration.PriceMissing, Origin: origin}
	found := false
	for _, row := range prices {
		if row.PriceType.ID != cfg.PriceType {
			continue
		}
		if found {
			return integration.Price{TypeID: cfg.PriceType, State: integration.PriceInvalid, Origin: origin}
		}
		found = true
		result.CurrencyID = row.Currency.id(currencyPath, "currency")
		switch {
		case len(row.Value) == 0 || bytes.Equal(row.Value, []byte("null")):
			continue
		case result.CurrencyID != cfg.CurrencyID:
			result.State = integration.PriceUnknownCurrency
			continue
		}
		value, ok := decimal(row.Value)
		minor, err := strconv.ParseInt(string(value), 10, 64)
		if !ok || err != nil || minor < 0 {
			result.State = integration.PriceInvalid
			continue
		}
		result.State = integration.PriceObserved
		result.Money = &integration.Money{MinorUnits: minor, Currency: integration.RUB}
	}
	return result
}

// decimal canonicalizes a JSON number without rounding and bounds expansion.
func decimal(raw json.RawMessage) (integration.Decimal, bool) {
	if len(raw) == 0 || len(raw) > 128 {
		return "", false
	}
	mantissa, power, hasPower := strings.Cut(strings.ToLower(string(raw)), "e")
	exponent := 0
	if hasPower {
		var err error
		exponent, err = strconv.Atoi(power)
		if err != nil || exponent < -128 || exponent > 128 {
			return "", false
		}
	}
	mantissa, negative := strings.CutPrefix(mantissa, "-")
	whole, fraction, _ := strings.Cut(mantissa, ".")
	if !digitsOnly(whole) || (fraction != "" && !digitsOnly(fraction)) {
		return "", false
	}
	digits := whole + fraction
	point := len(whole) + exponent
	switch {
	case point < 0:
		digits = strings.Repeat("0", -point) + digits
		point = 0
	case point > len(digits):
		digits += strings.Repeat("0", point-len(digits))
	}
	whole = strings.TrimLeft(digits[:point], "0")
	fraction = strings.TrimRight(digits[point:], "0")
	if whole == "" {
		whole = "0"
	}
	if fraction != "" {
		whole += "." + fraction
	}
	if negative && whole != "0" {
		whole = "-" + whole
	}
	return integration.Decimal(whole), true
}
