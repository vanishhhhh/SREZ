package usecase

import (
	"context"
	"crypto/rand"
	"time"

	"srez/internal/entities"
	"srez/internal/integration"
)

func (s *CRM) Discovery(ctx context.Context, actor, brand, connection int64, provider integration.ProviderID, credentials integration.Credentials) (integration.ConnectionOptions, error) {
	var empty integration.ConnectionOptions
	if err := s.syncAccess(brand); err != nil {
		return empty, err
	}
	var saved CRMConnection
	if connection != 0 {
		var envelope integration.CredentialEnvelope
		err := s.within(ctx, brand, actor, func(tx CRMTx) error {
			var err error
			saved, err = tx.Connection(ctx, connection)
			if err != nil {
				return err
			}
			if saved.State != CRMActive {
				return ErrConflict
			}
			envelope, err = tx.Credential(ctx, saved)
			return err
		})
		if err != nil {
			return empty, err
		}
		credentials, err = s.keys.Open(saved.credentialScope(), envelope)
		if err != nil {
			return empty, err
		}
		provider = saved.Provider
	}
	adapter, exists := s.registry.Lookup(provider)
	discovery, supported := adapter.(integration.ConnectionDiscovery)
	if !exists || !supported {
		return empty, entities.ErrInvalidValue
	}
	expires, err := s.jobs.TakeDiscoverySlot(ctx, actor, brand)
	if err != nil {
		return empty, err
	}
	select {
	case s.checks <- struct{}{}:
		defer func() { <-s.checks }()
	default:
		return empty, ErrCRMRateLimited
	}
	network, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	guard := func(ctx context.Context) error {
		return s.jobs.CheckDiscoverySlot(ctx, actor, brand, expires)
	}
	options, err := discovery.Discover(s.withVerificationGate(network, actor, brand, provider, saved, connection != 0, guard), credentials)
	if err != nil {
		return empty, err
	}
	if saved.Account != "" && options.Account != saved.Account {
		return empty, &integration.Error{Code: integration.AccountMismatch}
	}
	if err := s.verifyAuthority(network, actor, brand, saved, guard); err != nil {
		return empty, err
	}
	return options, nil
}

func (s *CRM) withVerificationGate(ctx context.Context, actor, brand int64, provider integration.ProviderID, saved CRMConnection, useSavedCredentials bool, extra func(context.Context) error) context.Context {
	return integration.WithRequestGate(ctx, func(ctx context.Context, account integration.AccountID) (func(time.Duration), error) {
		var release func(time.Duration)
		if s.jobs != nil {
			if useSavedCredentials {
				account = saved.Account
			}
			var err error
			release, err = s.jobs.AcquireProviderSlot(ctx, provider, account, rand.Text())
			if err != nil {
				return nil, err
			}
		}
		check, cancel := context.WithTimeout(ctx, crmDBTimeout)
		defer cancel()
		if err := s.verifyAuthority(check, actor, brand, saved, extra); err != nil {
			if release != nil {
				release(0)
			}
			return nil, err
		}
		return release, nil
	})
}

func (s *CRM) verifyAuthority(ctx context.Context, actor, brand int64, saved CRMConnection, extra func(context.Context) error) error {
	if extra != nil {
		if err := extra(ctx); err != nil {
			return err
		}
	}
	return s.within(ctx, brand, actor, func(tx CRMTx) error {
		if saved.ID == 0 {
			return nil
		}
		current, err := tx.Connection(ctx, saved.ID)
		if err != nil {
			return err
		}
		if current.State != CRMActive || current.Provider != saved.Provider || current.Account != saved.Account ||
			current.ConfigGeneration != saved.ConfigGeneration || current.CredentialGeneration != saved.CredentialGeneration {
			return ErrConflict
		}
		return nil
	})
}
