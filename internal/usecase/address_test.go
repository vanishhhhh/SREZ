package usecase

import (
	"context"
	"errors"
	"testing"

	"srez/internal/entities"
)

type testAddressBudget bool

func (b testAddressBudget) Reserve(context.Context, string, string) (bool, error) {
	return bool(b), nil
}

type testAddressProvider func(context.Context, string, *Locality) ([]AddressHint, error)

func (p testAddressProvider) Suggest(ctx context.Context, q string, l *Locality) ([]AddressHint, error) {
	return p(ctx, q, l)
}
func TestAddressLookupScopeAndLimits(t *testing.T) {
	calls := 0
	l := Locality{ID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", Level: "settlement"}
	provider := testAddressProvider(func(_ context.Context, _ string, local *Locality) ([]AddressHint, error) {
		calls++
		if local != nil && *local != l {
			t.Fatal("incorrect locality")
		}
		return []AddressHint{{Label: "Тест", Locality: l}}, nil
	})
	service := NewAddressSuggestions(provider, testAddressBudget(true), []byte("synthetic-key"))
	hints, err := service.Lookup(t.Context(), 1, "ip", "city", "Тест", "")
	if err != nil || len(hints) != 1 || hints[0].Scope == "" {
		t.Fatal(err)
	}
	for _, query := range []string{
		"Тест 8 000 111-22-33", "Лесная 000-00-00", "Тест ٨ ٠٠٠ ١١١-٢٢-٣٣",
		"Лесная +7 (000) 111-22-33", "Тест buyer@example.test", "Лесная тел. 123",
		"Тест Telegram покупатель", "Лесная кв. 19",
	} {
		if _, err := service.Lookup(t.Context(), 1, "ip", "city", query, ""); !errors.Is(err, entities.ErrInvalidValue) {
			t.Errorf("contact-like query accepted: %q, err=%v", query, err)
		}
	}
	scope := hints[0].Scope
	for _, req := range []struct {
		id           int64
		query, scope string
	}{{2, "Лесная", scope}, {1, "Лесная", scope + "x"}, {1, "квартира 19", scope}, {1, "80001112233", scope}} {
		if _, err = service.Lookup(t.Context(), req.id, "ip", "street", req.query, req.scope); !errors.Is(err, entities.ErrInvalidValue) {
			t.Fatal(err)
		}
	}
	if calls != 1 {
		t.Fatal("invalid request reached provider")
	}
	if _, err = service.Lookup(t.Context(), 1, "ip", "street", "ул 50 лет Октября", scope); err != nil {
		t.Fatal(err)
	}
	limited := NewAddressSuggestions(provider, testAddressBudget(false), []byte("synthetic-key"))
	if _, err = limited.Lookup(t.Context(), 1, "ip", "city", "Тест", ""); !errors.Is(err, ErrAddressLimited) || calls != 2 {
		t.Fatal(err, calls)
	}
}
