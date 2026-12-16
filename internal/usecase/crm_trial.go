package usecase

import (
	"context"
	"errors"
	"math/rand/v2"
	"time"

	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
)

// No HTTP route or background worker can start this separate acceptance run.
type TrialJournal interface {
	ClaimTrial(context.Context, bitrix24.Trial, int) (TrialAttempt, error)
	CheckTrialLease(context.Context, TrialAttempt) error
	SaveTrial(context.Context, TrialAttempt, bitrix24.Progress) error
	FinishTrial(context.Context, TrialAttempt, string, string, time.Duration) error
}

type TrialAttempt struct {
	Slot, Attempt int
	Target        string
	Progress      bitrix24.Progress
}

type TrialResult struct {
	State, Reason string
	DealID        int64
}

func (s *CRM) trialConnection(ctx context.Context, actor int64, t bitrix24.Trial) (*bitrix24.Adapter, CRMConnection, integration.Credentials, error) {
	provider, _ := s.registry.Lookup(integration.Bitrix24)
	a, ok := provider.(*bitrix24.Adapter)
	var saved CRMConnection
	var c integration.Credentials
	if !ok || !s.PortalEnabled(t.Brand) || s.jobs == nil {
		return nil, saved, c, ErrResourceHidden
	}
	err := s.within(ctx, t.Brand, actor, func(tx CRMTx) error {
		var err error
		saved, err = tx.Connection(ctx, t.Connection)
		if err != nil {
			return err
		}
		p := saved.Settings.Portal
		if saved.Provider != integration.Bitrix24 || saved.State != CRMActive || saved.Account != t.Account || saved.VerifiedDomain != t.Domain ||
			p == nil || p.Category == nil || *p.Category != t.Category || p.Stage != t.Initial || p.KeyField != t.KeyField || p.Responsible != t.Responsible {
			return ErrResourceHidden
		}
		env, err := tx.Credential(ctx, saved)
		if err != nil {
			return err
		}
		c, err = s.keys.Open(saved.credentialScope(), env)
		return err
	})
	return a, saved, c, err
}

func (s *CRM) CheckPortalTrial(ctx context.Context, actor int64, t bitrix24.Trial) error {
	a, saved, c, err := s.trialConnection(ctx, actor, t)
	if err != nil {
		return err
	}
	return a.CheckTrial(s.withVerificationGate(ctx, actor, t.Brand, integration.Bitrix24, saved, true, nil), c, t)
}

// RunPortalTrial performs one explicitly requested attempt. It never schedules
// another slot. A lost response requires reconciliation on the next invocation.
func (s *CRM) RunPortalTrial(ctx context.Context, actor int64, t bitrix24.Trial, slot int, j TrialJournal) (TrialResult, error) {
	var result TrialResult
	if j == nil || slot < 1 || slot > 2 {
		return result, ErrConflict
	}
	a, saved, c, err := s.trialConnection(ctx, actor, t)
	if err != nil {
		return result, err
	}
	if err = a.ValidateTrial(t); err != nil {
		return result, err
	}
	lease, err := j.ClaimTrial(ctx, t, slot)
	if err != nil {
		return result, err
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	guard := func(ctx context.Context) error { return j.CheckTrialLease(ctx, lease) }
	gated := s.withVerificationGate(ctx, actor, t.Brand, integration.Bitrix24, saved, true, guard)
	save := func(p bitrix24.Progress) error {
		if err := j.SaveTrial(ctx, lease, p); err != nil {
			return err
		}
		lease.Progress = p
		return nil
	}
	reason, err := a.DeliverTrial(gated, c, t, slot, lease.Progress, save)
	result = TrialResult{State: "review", Reason: reason, DealID: lease.Progress.ID}
	var delay time.Duration
	if err == nil && reason == "verified" {
		if err = s.verifyAuthority(ctx, actor, t.Brand, saved, guard); err == nil {
			result.State = "done"
		}
	}
	if err != nil {
		var cause *integration.Error
		switch {
		case errors.As(err, &cause):
			result.Reason = string(cause.Code)
			switch cause.Code {
			case integration.RateLimited, integration.ProviderUnavailable, integration.RequestTimeout, integration.InvalidResponse:
				if lease.Attempt < 5 {
					result.State = "retry"
					delay = max(cause.RetryAfter, time.Second*time.Duration(5<<lease.Attempt+rand.IntN(10)))
				}
			}
		case errors.Is(err, ErrResourceHidden), errors.Is(err, ErrForbidden), errors.Is(err, ErrConflict):
			result.Reason = "connection_changed"
		default:
			return TrialResult{}, err
		}
	}
	if err := j.FinishTrial(ctx, lease, result.State, result.Reason, delay); err != nil {
		return TrialResult{}, err
	}
	return result, nil
}
