package usecase

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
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
	if !exists || !supported || !s.capabilities(brand, provider).Discovery {
		return empty, entities.ErrInvalidValue
	}
	expires, err := s.jobs.TakeDiscoverySlot(ctx, actor, brand, provider)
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
		return s.jobs.CheckDiscoverySlot(ctx, actor, brand, provider, expires)
	}
	options, err := discovery.Discover(s.withVerificationGate(network, actor, brand, provider, saved, connection != 0, guard), credentials)
	if err != nil {
		return empty, err
	}
	if saved.ID != 0 && ((provider == integration.Bitrix24 && saved.VerifiedDomain != options.VerifiedDomain) || (provider != integration.Bitrix24 && options.Account != saved.Account)) {
		return empty, &integration.Error{Code: integration.AccountMismatch}
	}
	if err := s.verifyAuthority(network, actor, brand, saved, guard); err != nil {
		return empty, err
	}
	return options, nil
}

// A portal can be verified independently by two brands. Share only the
// provider rate limit, never the connection, credential or tenant account.
func verificationQuota(provider integration.ProviderID, saved CRMConnection, useSaved bool, requested integration.AccountID) integration.AccountID {
	if provider == integration.Bitrix24 {
		if !useSaved || saved.VerifiedDomain == "" {
			return ""
		}
		digest := sha256.Sum256([]byte(saved.VerifiedDomain))
		// PostgreSQL normalizes the 32 hex digits to its UUID quota key.
		return integration.AccountID(hex.EncodeToString(digest[:16]))
	}
	if useSaved {
		return saved.Account
	}
	return requested
}

func (s *CRM) withVerificationGate(ctx context.Context, actor, brand int64, provider integration.ProviderID, saved CRMConnection, useSavedCredentials bool, extra func(context.Context) error) context.Context {
	return integration.WithRequestGate(ctx, func(ctx context.Context, account integration.AccountID) (func(time.Duration), error) {
		var release func(time.Duration)
		if s.jobs != nil {
			account = verificationQuota(provider, saved, useSavedCredentials, account)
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
		if current.State != saved.State || current.Provider != saved.Provider || current.Account != saved.Account || current.VerifiedDomain != saved.VerifiedDomain ||
			current.ConfigGeneration != saved.ConfigGeneration || current.CredentialGeneration != saved.CredentialGeneration {
			return ErrConflict
		}
		return nil
	})
}
