package usecase

import (
	"context"
	"errors"
	"time"

	"srez/internal/entities"
	"srez/internal/integration"
)

const CRMActive = "active"
const CRMDisabled = "disabled"
const CRMRevoked = "revoked"

var ErrCRMRateLimited = errors.New("CRM verification rate limit reached")

type CRMSettings struct {
	Portal     *integration.PortalSettings `json:"portal,omitempty"`
	Stores     []integration.ExternalID    `json:"store_ids"`
	PriceType  integration.ExternalID      `json:"price_type_id"`
	CurrencyID integration.ExternalID      `json:"currency_id"`
	Currency   integration.Currency        `json:"currency"`
}

type CRMConnection struct {
	Simulations          []SimulationStatus     `json:"simulations,omitempty"`
	Capabilities         CRMCapabilities        `json:"capabilities"`
	VerifiedDomain       string                 `json:"-"`
	ID                   int64                  `json:"id"`
	BrandID              int64                  `json:"brand_id"`
	Provider             integration.ProviderID `json:"provider"`
	Account              integration.AccountID  `json:"external_account_id"`
	State                string                 `json:"state"`
	Settings             CRMSettings            `json:"settings,omitzero"`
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
	TakeVerificationSlot(context.Context, integration.ProviderID) error
	Credential(context.Context, CRMConnection) (integration.CredentialEnvelope, error)
	CreateConnection(context.Context, CRMConnection) (CRMConnection, error)
	SaveCredential(context.Context, CRMConnection, integration.CredentialEnvelope) error
	UpdateConnection(context.Context, CRMConnection, string) (CRMConnection, error)
	AuditConnection(context.Context, int64, string) error
}

type CRM struct {
	SimulationEnvironment string
	bitrixBrands          map[int64]bool
	repo                  CRMRepository
	registry              integration.Registry
	keys                  *integration.CredentialKeys
	brands                map[int64]struct{}
	allBrandJobs          func(context.Context) ([]int64, error)
	checks                chan struct{}
	jobs                  CRMJobStore
	imports               CRMImportStore
	workerEnabled         bool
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

// NewCRMForAllBrands removes the rollout list only. Repository ownership checks
// still apply to every operation. Workers discover newly connected brands.
func NewCRMForAllBrands(repo CRMRepository, registry integration.Registry, keys *integration.CredentialKeys, connected func(context.Context) ([]int64, error)) *CRM {
	if keys == nil || connected == nil {
		return nil
	}
	return &CRM{repo: repo, registry: registry, keys: keys, allBrandJobs: connected, checks: make(chan struct{}, 4)}
}

func (s *CRM) allowsBrand(id int64) bool {
	_, listed := s.brands[id]
	return id > 0 && (s.allBrandJobs != nil || listed)
}

func (s *CRM) workerBrands(ctx context.Context) ([]int64, error) {
	if s.allBrandJobs != nil {
		ids, err := s.allBrandJobs(ctx)
		if err != nil {
			return nil, err
		}
		// The sync queue interprets nil as unrestricted.
		if ids == nil {
			ids = []int64{}
		}
		return ids, nil
	}
	ids := make([]int64, 0, len(s.brands))
	for id := range s.brands {
		ids = append(ids, id)
	}
	return ids, nil
}

func (s *CRM) within(ctx context.Context, brand, actor int64, fn func(CRMTx) error) error {
	if !s.allowsBrand(brand) {
		return ErrResourceHidden
	}
	return s.repo.WithinCRMBrand(ctx, brand, actor, fn)
}

func (s *CRM) List(ctx context.Context, actor, brand, after int64) (result []CRMConnection, err error) {
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		result, err = tx.Connections(ctx, after)
		for i := range result {
			s.describe(&result[i])
		}
		return err
	})
	return
}

func (s *CRM) Get(ctx context.Context, actor, brand, id int64) (result CRMConnection, err error) {
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		result, err = tx.Connection(ctx, id)
		s.describe(&result)
		if err == nil && result.Provider == integration.Bitrix24 && s.PortalEnabled(brand) && s.SimulationEnvironment != "" {
			if reader, ok := tx.(SimulationReader); ok {
				result.Simulations, err = reader.Simulations(ctx, s.SimulationEnvironment, result.Account)
			}
		}
		return err
	})
	return
}

func (s *CRM) Create(ctx context.Context, actor, brand int64, provider integration.ProviderID, settings CRMSettings, credentials integration.Credentials) (result CRMConnection, err error) {
	adapter, exists := s.registry.Checker(provider)
	if !exists || !s.capabilities(brand, provider).Check || !validCRMSettings(provider, settings) {
		return result, entities.ErrInvalidValue
	}
	if err = s.within(ctx, brand, actor, func(tx CRMTx) error { return tx.TakeVerificationSlot(ctx, provider) }); err != nil {
		return
	}
	identity, err := s.verify(s.withVerificationGate(ctx, actor, brand, provider, CRMConnection{}, false, nil), adapter, CRMConnection{}, settings, credentials)
	if err != nil {
		return result, err
	}
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		result, err = tx.CreateConnection(ctx, CRMConnection{
			BrandID: brand, Provider: provider, Account: identity.Account, VerifiedDomain: identity.VerifiedDomain, State: CRMActive, Settings: settings,
		})
		if err != nil {
			return err
		}
		if err = s.saveCredential(ctx, tx, result, credentials); err != nil {
			return err
		}
		s.describe(&result)
		return tx.AuditConnection(ctx, result.ID, "created")
	})
	return
}

const crmChecked = "checked"
const crmSettingsChanged = "settings_changed"
const crmCredentialsReplaced = "credentials_replaced"

func (s *CRM) PortalEnabled(brand int64) bool {
	return s.capabilities(brand, integration.Bitrix24).Discovery
}
func (s *CRM) Resume(ctx context.Context, actor, brand, id int64) (CRMConnection, error) {
	return s.verifyExisting(ctx, actor, brand, id, "resumed", CRMSettings{}, integration.Credentials{})
}

func (s *CRM) Check(ctx context.Context, actor, brand, id int64) (CRMConnection, error) {
	return s.verifyExisting(ctx, actor, brand, id, crmChecked, CRMSettings{}, integration.Credentials{})
}

func (s *CRM) SetSettings(ctx context.Context, actor, brand, id int64, settings CRMSettings) (CRMConnection, error) {
	if !validCRMSettings(integration.MoySklad, settings) {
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
		if !s.capabilities(brand, before.Provider).Check || (event == crmSettingsChanged && before.Provider != integration.MoySklad) {
			return ErrResourceHidden
		}
		if event == "resumed" {
			if before.Provider != integration.Bitrix24 || before.State != CRMDisabled {
				return ErrConflict
			}
		} else if before.State != CRMActive {
			return ErrConflict
		}
		if event != crmCredentialsReplaced {
			envelope, err = tx.Credential(ctx, before)
			if err != nil {
				return err
			}
		}
		return tx.TakeVerificationSlot(ctx, before.Provider)
	})
	if err != nil {
		return
	}
	if event != crmSettingsChanged {
		settings = before.Settings
	}
	adapter, exists := s.registry.Checker(before.Provider)
	if !exists {
		return result, integration.ErrCredentialUnavailable
	}
	if event != crmCredentialsReplaced {
		credentials, err = s.keys.Open(before.credentialScope(), envelope)
	}
	if err == nil {
		_, err = s.verify(s.withVerificationGate(ctx, actor, brand, before.Provider, before, event != crmCredentialsReplaced, nil), adapter, before, settings, credentials)
	}
	verifyErr := err
	err = s.within(ctx, brand, actor, func(tx CRMTx) error {
		current, err := tx.Connection(ctx, id)
		if err != nil {
			return err
		}
		if current.State != before.State || current.Provider != before.Provider || current.Account != before.Account || current.VerifiedDomain != before.VerifiedDomain ||
			current.ConfigGeneration != before.ConfigGeneration || current.CredentialGeneration != before.CredentialGeneration ||
			(event == crmChecked && !current.LastCheckedAt.Equal(before.LastCheckedAt)) {
			return ErrConflict
		}
		if verifyErr != nil && (event != crmChecked || errors.Is(verifyErr, ErrCRMRateLimited)) {
			return verifyErr
		}
		current.Diagnostic = crmDiagnostic(verifyErr)
		switch event {
		case "resumed":
			current.State = CRMActive
			current.ConfigGeneration++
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
		s.describe(&result)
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
			s.describe(&result)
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
		s.describe(&result)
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

func (s *CRM) verify(ctx context.Context, adapter integration.Adapter, expected CRMConnection, settings CRMSettings, credentials integration.Credentials) (integration.ConnectionIdentity, error) {
	select {
	case s.checks <- struct{}{}:
		defer func() { <-s.checks }()
	default:
		return integration.ConnectionIdentity{}, ErrCRMRateLimited
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cfg := integration.ConnectionConfig{
		Portal: settings.Portal, ExpectedAccount: expected.Account, Stores: settings.Stores, PriceType: settings.PriceType, CurrencyID: settings.CurrencyID,
	}
	identity, err := adapter.CheckConnection(ctx, cfg, credentials)
	if err != nil {
		if errors.Is(err, ErrResourceHidden) || errors.Is(err, ErrForbidden) || errors.Is(err, ErrConflict) || errors.Is(err, ErrCRMRateLimited) {
			return integration.ConnectionIdentity{}, err
		}
		return integration.ConnectionIdentity{}, &integration.Error{Code: integration.ErrorCode(crmDiagnostic(err))}
	}
	if !matchesIdentity(adapter.Provider(), expected, settings, identity, credentials) {
		return integration.ConnectionIdentity{}, &integration.Error{Code: integration.AccountMismatch}
	}
	return identity, nil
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
