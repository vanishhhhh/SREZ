package usecase

import (
	"regexp"
	"slices"
	"strings"

	"srez/internal/integration"
)

type CRMCapabilities struct {
	Check     bool `json:"check"`
	Discovery bool `json:"discovery"`
	Catalog   bool `json:"catalog"`
	Import    bool `json:"import"`
	Deals     bool `json:"deals"`
}

// ConfigureBitrix24 is called once at startup. An allowlist alone cannot
// enable network operations: a checker must also be registered.
func (s *CRM) ConfigureBitrix24(brands []int64) {
	s.bitrixBrands = make(map[int64]bool)
	for _, id := range brands {
		if _, ok := s.brands[id]; ok {
			s.bitrixBrands[id] = true
		}
	}
}

func (s *CRM) capabilities(brand int64, id integration.ProviderID) CRMCapabilities {
	var caps CRMCapabilities
	if _, ok := s.brands[brand]; !ok {
		return caps
	}
	switch id {
	case integration.MoySklad:
		adapter, _ := s.registry.Lookup(id)
		_, caps.Discovery = adapter.(integration.ConnectionDiscovery)
		_, caps.Catalog = s.registry.Catalog(id)
		caps.Import = caps.Catalog && s.imports != nil
	case integration.Bitrix24:
		adapter, _ := s.registry.Lookup(id)
		if !s.bitrixBrands[brand] {
			return caps
		}
		_, caps.Discovery = adapter.(integration.ConnectionDiscovery)
	default:
		return caps
	}
	_, caps.Check = s.registry.Checker(id)
	return caps
}

func (s *CRM) describe(c *CRMConnection) {
	c.Capabilities = s.capabilities(c.BrandID, c.Provider)
}

var crmUUID = regexp.MustCompile("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")
var portalDomain = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

func validCRMSettings(provider integration.ProviderID, settings CRMSettings) bool {
	if provider == integration.Bitrix24 {
		return len(settings.Stores) == 0 && settings.PriceType == "" && settings.CurrencyID == "" && settings.Currency == ""
	}
	if settings.Portal != nil || provider != integration.MoySklad || settings.Currency != integration.RUB ||
		!crmUUID.MatchString(string(settings.PriceType)) || !crmUUID.MatchString(string(settings.CurrencyID)) ||
		len(settings.Stores) == 0 || len(settings.Stores) > 20 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range settings.Stores {
		key := strings.ToLower(string(id))
		if !crmUUID.MatchString(key) || seen[key] {
			return false
		}
		seen[key] = true
	}
	return true
}

func matchesIdentity(provider integration.ProviderID, expected CRMConnection, settings CRMSettings, got integration.ConnectionIdentity, secret integration.Credentials) bool {
	if got.Provider != provider || !slices.Equal(got.Stores, settings.Stores) {
		return false
	}
	if provider == integration.Bitrix24 {
		// Only a verified, canonical host can identify a portal. The DB assigns
		// a persistent internal UUID, independent of the credential generation.
		domain := got.VerifiedDomain
		return got.Account == "" && len(domain) <= 253 && portalDomain.MatchString(domain) &&
			!strings.Contains(domain, strings.ToLower(secret.Secret())) &&
			(expected.ID == 0 || expected.VerifiedDomain == domain)
	}
	return provider == integration.MoySklad && got.VerifiedDomain == "" && crmUUID.MatchString(string(got.Account)) &&
		!strings.Contains(string(got.Account), secret.Secret()) && (expected.Account == "" || got.Account == expected.Account)
}
