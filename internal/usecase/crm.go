package usecase

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"srez/internal/entities"
	"srez/internal/integration"
)

const CRMActive = "active"
const CRMDisabled = "disabled"
const CRMRevoked = "revoked"

var ErrCRMRateLimited = errors.New("CRM verification rate limit reached")

type CRMSettings struct {
	Stores     []integration.ExternalID `json:"store_ids"`
	PriceType  integration.ExternalID   `json:"price_type_id"`
	CurrencyID integration.ExternalID   `json:"currency_id"`
	Currency   integration.Currency     `json:"currency"`
}

type CRMConnection struct {
	ID                   int64                  `json:"id"`
	BrandID              int64                  `json:"brand_id"`
	Provider             integration.ProviderID `json:"provider"`
	Account              integration.AccountID  `json:"external_account_id"`
	State                string                 `json:"state"`
	Settings             CRMSettings            `json:"settings"`
	LastCheckedAt        time.Time              `json:"last_checked_at"`
	LastSyncedAt         *time.Time             `json:"last_synced_at"`
	LastProductCount     *int                   `json:"last_product_count"`
	Diagnostic           string                 `json:"diagnostic"`
	ConfigGeneration     int64                  `json:"-"`
	CredentialGeneration int64                  `json:"-"`
}

func (c CRMConnection) credentialScope() integration.CredentialScope {
	return integration.CredentialScope{
		BrandID: c.BrandID, ConnectionID: c.ID, Provider: c.Provider, Generation: c.CredentialGeneration,
	}
}

type CRMRepository interface {
	WithinCRMBrand(ctx context.Context, brand, actor int64, f func(CRMTx) error) error
}

type CRMTx interface {
	Connection(context.Context, int64) (CRMConnection, error)
	Connections(context.Context, int64) ([]CRMConnection, error)
	TakeVerificationSlot(context.Context) error
	Credential(context.Context, CRMConnection) (integration.CredentialEnvelope, error)
	CreateConnection(context.Context, CRMConnection) (CRMConnection, error)
	SaveCredential(context.Context, CRMConnection, integration.CredentialEnvelope) error
	UpdateConnection(context.Context, CRMConnection, string) (CRMConnection, error)
	AuditConnection(context.Context, int64, string) error
}

type CRM struct {
	repo          CRMRepository
	registry      integration.Registry
	keys          *integration.CredentialKeys
	brands        map[int64]struct{}
	checks        chan struct{}
	jobs          CRMJobStore
	imports       CRMImportStore
	workerEnabled bool
}

func NewCRM(repo CRMRepository, registry integration.Registry, keys *integration.CredentialKeys, brands []int64) *CRM {
	if keys == nil || len(brands) == 0 {
		return nil
	}
	allowed := make(map[int64]struct{}, len(brands))
	for _, brand := range brands {
		allowed[brand] = struct{}{}
	}
	return &CRM{repo: repo, registry: registry, keys: keys, brands: allowed, checks: make(chan struct{}, 4)}
}

func (s *CRM) within(ctx context.Context, brand, actor int64, fn func(CRMTx) error) error {
	if _, ok := s.brands[brand]; !ok {
		return ErrResourceHidden
	}
	return s.repo.WithinCRMBrand(ctx, brand, actor, fn)
}

func (s *CRM) List(ctx context.Context, actor, brand, after int64) (result []CRMConnection, err error) {
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		result, err = tx.Connections(ctx, after)
		return err
	})
	return
}

func (s *CRM) Get(ctx context.Context, actor, brand, id int64) (result CRMConnection, err error) {
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		result, err = tx.Connection(ctx, id)
		return err
	})
	return
}

func validCRMSettings(settings CRMSettings) bool {
	return settings.Currency == integration.RUB &&
		len(settings.PriceType) == 36 && len(settings.CurrencyID) == 36 &&
		len(settings.Stores) > 0 && len(settings.Stores) <= 20
}

func (s *CRM) Create(ctx context.Context, actor, brand int64, provider integration.ProviderID, settings CRMSettings, credentials integration.Credentials) (result CRMConnection, err error) {
	adapter, exists := s.registry.Lookup(provider)
	if !exists || !validCRMSettings(settings) {
		return result, entities.ErrInvalidValue
	}
	if err = s.within(ctx, brand, actor, func(tx CRMTx) error { return tx.TakeVerificationSlot(ctx) }); err != nil {
		return
	}
	account, err := s.verify(s.withVerificationGate(ctx, actor, brand, provider, CRMConnection{}, false, nil), adapter, "", settings, credentials)
	if err != nil {
		return result, err
	}
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		result, err = tx.CreateConnection(ctx, CRMConnection{
			BrandID: brand, Provider: provider, Account: account, State: CRMActive, Settings: settings,
		})
		if err != nil {
			return err
		}
		if err = s.saveCredential(ctx, tx, result, credentials); err != nil {
			return err
		}
		return tx.AuditConnection(ctx, result.ID, "created")
	})
	return
}

const crmChecked = "checked"
const crmSettingsChanged = "settings_changed"
const crmCredentialsReplaced = "credentials_replaced"

func (s *CRM) Check(ctx context.Context, actor, brand, id int64) (CRMConnection, error) {
	return s.verifyExisting(ctx, actor, brand, id, crmChecked, CRMSettings{}, integration.Credentials{})
}

func (s *CRM) SetSettings(ctx context.Context, actor, brand, id int64, settings CRMSettings) (CRMConnection, error) {
	if !validCRMSettings(settings) {
		return CRMConnection{}, entities.ErrInvalidValue
	}
	return s.verifyExisting(ctx, actor, brand, id, crmSettingsChanged, settings, integration.Credentials{})
}

func (s *CRM) ReplaceCredentials(ctx context.Context, actor, brand, id int64, credentials integration.Credentials) (CRMConnection, error) {
	return s.verifyExisting(ctx, actor, brand, id, crmCredentialsReplaced, CRMSettings{}, credentials)
}

func (s *CRM) verifyExisting(ctx context.Context, actor, brand, id int64, event string, settings CRMSettings, credentials integration.Credentials) (result CRMConnection, err error) {
	var before CRMConnection
	var envelope integration.CredentialEnvelope
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		before, err = tx.Connection(ctx, id)
		if err != nil {
			return err
		}
		if before.State != CRMActive {
			return ErrConflict
		}
		if event != crmCredentialsReplaced {
			envelope, err = tx.Credential(ctx, before)
			if err != nil {
				return err
			}
		}
		return tx.TakeVerificationSlot(ctx)
	})
	if err != nil {
		return
	}
	if event != crmSettingsChanged {
		settings = before.Settings
	}
	adapter, exists := s.registry.Lookup(before.Provider)
	if !exists {
		return result, integration.ErrCredentialUnavailable
	}
	if event != crmCredentialsReplaced {
		credentials, err = s.keys.Open(before.credentialScope(), envelope)
	}
	if err == nil {
		_, err = s.verify(s.withVerificationGate(ctx, actor, brand, before.Provider, before, event != crmCredentialsReplaced, nil), adapter, before.Account, settings, credentials)
	}
	verifyErr := err
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		current, err := tx.Connection(ctx, id)
		if err != nil {
			return err
		}
		if current.State != CRMActive || current.Provider != before.Provider || current.Account != before.Account ||
			current.ConfigGeneration != before.ConfigGeneration || current.CredentialGeneration != before.CredentialGeneration ||
			(event == crmChecked && !current.LastCheckedAt.Equal(before.LastCheckedAt)) {
			return ErrConflict
		}
		if verifyErr != nil && (event != crmChecked || errors.Is(verifyErr, ErrCRMRateLimited)) {
			return verifyErr
		}
		current.Diagnostic = crmDiagnostic(verifyErr)
		switch event {
		case crmSettingsChanged:
			current.Settings = settings
			current.ConfigGeneration++
		case crmCredentialsReplaced:
			current.CredentialGeneration++
			if err = s.saveCredential(ctx, tx, current, credentials); err != nil {
				return err
			}
		}
		result, err = tx.UpdateConnection(ctx, current, event)
		return err
	})
	return
}

func (s *CRM) Disconnect(ctx context.Context, actor, brand, id int64, revoke bool) (result CRMConnection, err error) {
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		current, err := tx.Connection(ctx, id)
		if err != nil {
			return err
		}
		if current.State == CRMRevoked || (!revoke && current.State == CRMDisabled) {
			result = current
			return nil
		}
		current.ConfigGeneration++
		current.State = CRMDisabled
		if revoke {
			current.State = CRMRevoked
			current.CredentialGeneration++
		}
		current.Diagnostic = current.State
		result, err = tx.UpdateConnection(ctx, current, current.State)
		return err
	})
	return
}

func (s *CRM) saveCredential(ctx context.Context, tx CRMTx, connection CRMConnection, credentials integration.Credentials) error {
	envelope, err := s.keys.Seal(connection.credentialScope(), credentials)
	if err != nil {
		return err
	}
	return tx.SaveCredential(ctx, connection, envelope)
}

func (s *CRM) verify(ctx context.Context, adapter integration.Adapter, expected integration.AccountID, settings CRMSettings, credentials integration.Credentials) (integration.AccountID, error) {
	select {
	case s.checks <- struct{}{}:
		defer func() { <-s.checks }()
	default:
		return "", ErrCRMRateLimited
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cfg := integration.ConnectionConfig{
		ExpectedAccount: expected, Stores: settings.Stores, PriceType: settings.PriceType, CurrencyID: settings.CurrencyID,
	}
	identity, err := adapter.CheckConnection(ctx, cfg, credentials)
	if err != nil {
		if errors.Is(err, ErrResourceHidden) || errors.Is(err, ErrForbidden) || errors.Is(err, ErrConflict) || errors.Is(err, ErrCRMRateLimited) {
			return "", err
		}
		return "", &integration.Error{Code: integration.ErrorCode(crmDiagnostic(err))}
	}
	if identity.Provider != adapter.Provider() || len(identity.Account) != 36 ||
		strings.Contains(string(identity.Account), credentials.BearerToken()) ||
		(expected != "" && identity.Account != expected) || !slices.Equal(identity.Stores, settings.Stores) {
		return "", &integration.Error{Code: integration.AccountMismatch}
	}
	return identity.Account, nil
}

func crmDiagnostic(err error) string {
	if err == nil {
		return "ok"
	}
	if errors.Is(err, integration.ErrCredentialUnavailable) {
		return "credential_unavailable"
	}
	var provider *integration.Error
	if errors.As(err, &provider) {
		switch provider.Code {
		case integration.InvalidConfig, integration.InvalidCredentials, integration.PermissionDenied,
			integration.RateLimited, integration.ProviderUnavailable, integration.RequestTimeout,
			integration.InvalidResponse, integration.UnsupportedCurrency, integration.AccountMismatch,
			integration.ResourceLimitExceeded, integration.ResourceNotFound, integration.RequestRejected:
			return string(provider.Code)
		}
	}
	return string(integration.ProviderUnavailable)
}
