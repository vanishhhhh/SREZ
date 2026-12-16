package integration_test

import (
	"testing"

	"srez/internal/integration"
	"srez/internal/integration/moysklad"
)

func TestRegistrySeparatesCapabilities(t *testing.T) {
	ms := moysklad.New()
	portal := integration.ReservedProvider(integration.Bitrix24)
	r, err := integration.NewRegistry(ms, portal)
	if err != nil {
		t.Fatal(err)
	}
	if p, ok := r.Lookup(integration.Bitrix24); !ok || p != portal {
		t.Fatal("missing portal")
	}
	if _, ok := r.Checker(integration.Bitrix24); ok {
		t.Fatal("reserved portal must not check credentials")
	}
	if _, ok := r.Catalog(integration.Bitrix24); ok {
		t.Fatal("unexpected catalog")
	}
	if _, ok := r.Catalog(integration.MoySklad); !ok {
		t.Fatal("MoySklad lost catalog")
	}
	if _, ok := r.Lookup("unknown"); ok {
		t.Fatal("unknown provider")
	}
	for _, providers := range [][]integration.Provider{{nil}, {ms, ms}, {portal, portal}, {integration.ReservedProvider("")}} {
		if _, err := integration.NewRegistry(providers...); err == nil {
			t.Fatal("invalid provider accepted")
		}
	}
}
