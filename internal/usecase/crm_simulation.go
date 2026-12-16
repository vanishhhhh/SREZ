package usecase

import (
	"context"
	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
)

func (s *CRM) SimulateDeal(ctx context.Context, scope integration.CredentialScope, k integration.CredentialEnvelope, snapshot bitrix24.Snapshot, stage string, p bitrix24.Progress, save bitrix24.Checkpoint) (string, error) {
	provider, _ := s.registry.Lookup(integration.Bitrix24)
	a, ok := provider.(*bitrix24.Adapter)
	if !ok || scope.Provider != integration.Bitrix24 || !s.PortalEnabled(scope.BrandID) {
		return "disabled", nil
	}
	cred, err := s.keys.Open(scope, k)
	if err != nil {
		return "credential_unavailable", nil
	}
	return a.Deliver(ctx, cred, snapshot, stage, p, save)
}

type SimulationStatus struct {
	Order  int64  `json:"order" db:"brand_order_id"`
	Deal   int64  `json:"deal" db:"deal_id"`
	State  string `json:"state"`
	Reason string `json:"reason"`
	Next   string `json:"next"`
}
type SimulationReader interface {
	Simulations(context.Context, string, integration.AccountID) ([]SimulationStatus, error)
}
