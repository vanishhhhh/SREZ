package usecase

import (
	"strings"
	"testing"

	"srez/internal/integration"
)

func TestCRMProviderSettings(t *testing.T) {
	const id = "00000000-0000-0000-0000-000000000001"
	valid := CRMSettings{Stores: []integration.ExternalID{id}, Currency: integration.RUB, PriceType: id, CurrencyID: id}
	if !validCRMSettings(integration.MoySklad, valid) || !validCRMSettings(integration.Bitrix24, CRMSettings{}) {
		t.Fatal("valid settings rejected")
	}
	if validCRMSettings(integration.Bitrix24, valid) || validCRMSettings(integration.MoySklad, CRMSettings{}) || validCRMSettings("unknown", valid) {
		t.Fatal("wrong settings accepted")
	}
	for _, bad := range []CRMSettings{
		{Currency: integration.RUB, PriceType: id, CurrencyID: id, Stores: []integration.ExternalID{id, id}},
		{Currency: integration.RUB, PriceType: integration.ExternalID(strings.Repeat("x", 36)), CurrencyID: id, Stores: valid.Stores},
		{Currency: integration.RUB, PriceType: id, CurrencyID: id, Stores: []integration.ExternalID{"123"}},
		{Currency: "EUR", PriceType: id, CurrencyID: id, Stores: valid.Stores},
	} {
		if validCRMSettings(integration.MoySklad, bad) {
			t.Fatal("bad MoySklad settings accepted")
		}
	}
}

func TestCRMPortalIdentity(t *testing.T) {
	secret := integration.Secret("synthetic-secret-value")
	got := integration.ConnectionIdentity{Provider: integration.Bitrix24, VerifiedDomain: "pilot.example.test"}
	check := func(id integration.ConnectionIdentity) bool {
		return matchesIdentity(integration.Bitrix24, CRMConnection{}, CRMSettings{}, id, secret)
	}
	if !check(got) {
		t.Fatal("verified domain rejected")
	}
	for _, host := range []string{"", "Pilot.example.test", "pilot.example.test/rest/secret", "https://pilot.example.test", "synthetic-secret-value.example.test", "-bad.example.test"} {
		got.VerifiedDomain = host
		if check(got) {
			t.Fatal("non-canonical portal identity accepted")
		}
	}
	got.VerifiedDomain = "pilot.example.test"
	got.Account = "00000000-0000-0000-0000-000000000001"
	if check(got) {
		t.Fatal("provider chose internal UUID")
	}
}
