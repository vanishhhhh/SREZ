package payments

import (
	"context"
	"testing"
)

type recoveryQueueFixture struct {
	Store
	request  RecoveryRequest
	finished bool
	proof    *ProviderPayment
}

func (s *recoveryQueueFixture) ClaimRecovery(context.Context) (*RecoveryRequest, error) {
	return &s.request, nil
}
func (s *recoveryQueueFixture) FinishRecovery(_ context.Context, r RecoveryRequest, p *ProviderPayment) error {
	s.finished = r.ID == s.request.ID && r.Claim == s.request.Claim
	s.proof = p
	return nil
}
func TestRecoveryQueueOnlyPersistsAuthenticatedEvidence(t *testing.T) {
	a := Attempt{ID: "attempt", OrderID: 8, Status: "manual_review", Amount: 100}
	store := &recoveryQueueFixture{request: RecoveryRequest{ID: 1, Claim: 2, Attempt: a, Candidate: "provider"}}
	provider := &fixtureProvider{result: ProviderPayment{ID: "provider", AttemptID: a.ID, OrderID: "8", ShopID: "71", Amount: 100, Test: true}}
	service := New(store, provider, "", "71")
	if err := service.reconcileRecovery(t.Context()); err != nil || !store.finished || store.proof == nil {
		t.Fatal("valid evidence was not scheduled", err)
	}
	provider.result.AttemptID = "unrelated"
	store.finished = false
	if err := service.reconcileRecovery(t.Context()); err != nil || !store.finished || store.proof != nil {
		t.Fatal("conflicting evidence was accepted", err)
	}
}
