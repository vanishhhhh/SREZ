package integration

import (
	"context"
	"fmt"
	"time"
)

type ProviderID string
type AccountID string
type ExternalID string
type Currency string

const (
	MoySklad        ProviderID = "moysklad"
	Bitrix24        ProviderID = "bitrix24"
	MoySkladVersion            = "moysklad/1.2"
)

const RUB Currency = "RUB"

// Credentials keeps provider secrets out of formatted diagnostics.
type Credentials struct{ token string }

func Secret(value string) Credentials { return Credentials{token: value} }
func (c Credentials) Secret() string  { return c.token }

// BearerToken preserves the existing MoySklad API.
func BearerToken(token string) Credentials     { return Secret(token) }
func (c Credentials) BearerToken() string      { return c.token }
func (Credentials) Format(s fmt.State, _ rune) { _, _ = s.Write([]byte("[redacted]")) }

type ConnectionConfig struct {
	Portal          *PortalSettings
	ExpectedAccount AccountID
	Stores          []ExternalID
	PriceType       ExternalID
	CurrencyID      ExternalID
}

type ConnectionIdentity struct {
	// Supplied by a portal checker, never accepted as a client-provided account ID.
	VerifiedDomain string
	Provider       ProviderID
	Account        AccountID
	Stores         []ExternalID
	StoreNames     map[ExternalID]string
	PriceTypes     []PriceType
}

type PriceType struct {
	ID   ExternalID `json:"id"`
	Name string     `json:"name"`
}

type ErrorCode string

const (
	InvalidConfig           ErrorCode = "invalid_config"
	InvalidCredentials      ErrorCode = "invalid_credentials"
	PermissionDenied        ErrorCode = "permission_denied"
	RateLimited             ErrorCode = "rate_limited"
	ProviderUnavailable     ErrorCode = "provider_unavailable"
	RequestTimeout          ErrorCode = "request_timeout"
	InvalidResponse         ErrorCode = "invalid_response"
	PaginationInconsistency ErrorCode = "pagination_inconsistency"
	UnsupportedCurrency     ErrorCode = "unsupported_currency"
	AccountMismatch         ErrorCode = "account_mismatch"
	ResourceLimitExceeded   ErrorCode = "resource_limit_exceeded"
	Canceled                ErrorCode = "canceled"
	ResourceNotFound        ErrorCode = "resource_not_found"
	RequestRejected         ErrorCode = "request_rejected"
)

type Error struct {
	Code       ErrorCode
	HTTPStatus int
	RetryAfter time.Duration
}

func (e *Error) Error() string { return "integration: " + string(e.Code) }

type Product struct {
	ID          ExternalID
	Name        string
	Description string
	SKU         string
	Archived    bool
	UpdatedAt   time.Time
	ObservedAt  time.Time
	Price       Price
}

type OfferKind string

const (
	Variant    OfferKind = "variant"
	Standalone OfferKind = "standalone"
)

type Attribute struct {
	ID    ExternalID
	Name  string
	Value string
}

type Offer struct {
	ID          ExternalID
	ParentID    ExternalID
	Kind        OfferKind
	SKU         string
	Name        string
	Description string
	Attributes  []Attribute
	Color       string
	Size        string
	Archived    bool
	UpdatedAt   time.Time
	ObservedAt  time.Time
	Price       Price
}

type PriceState string

const (
	PriceObserved        PriceState = "observed"
	PriceMissing         PriceState = "missing"
	PriceInvalid         PriceState = "invalid"
	PriceUnknownCurrency PriceState = "unsupported_currency"
)

type PriceOrigin string

const (
	ProductPrice       PriceOrigin = "product"
	PriceOriginUnknown PriceOrigin = "unknown"
)

type Money struct {
	MinorUnits int64
	Currency   Currency
}

type Price struct {
	TypeID     ExternalID
	CurrencyID ExternalID
	Money      *Money
	State      PriceState
	Origin     PriceOrigin
}

type StockState string

const (
	StockObserved    StockState = "observed"
	StockMissing     StockState = "missing"
	StockUnavailable StockState = "unavailable"
	StockUnallocated StockState = "unallocated"
	StockNegative    StockState = "negative"
)

type QuantityKind string

const FreeStock QuantityKind = "free_stock"

// Decimal is a base-ten representation with no binary rounding.
type Decimal string

type StockObservation struct {
	OfferID    ExternalID
	OfferKind  OfferKind
	StoreID    ExternalID
	Kind       QuantityKind
	Quantity   *Decimal
	State      StockState
	ObservedAt time.Time
}

type Pagination struct {
	Offset int
	Limit  int
	Total  int
}

// Page contains a contiguous part of a completed, normalized stream.
type Page[T any] struct {
	Pagination
	Rows []T
}

type Snapshot struct {
	AdapterVersion string
	Identity       ConnectionIdentity
	PriceType      ExternalID
	CurrencyID     ExternalID
	StartedAt      time.Time
	FinishedAt     time.Time
	Products       []Page[Product]
	Offers         []Page[Offer]
	Stock          []Page[StockObservation]
}

type Provider interface {
	Provider() ProviderID
}

type ConnectionChecker interface {
	CheckConnection(context.Context, ConnectionConfig, Credentials) (ConnectionIdentity, error)
}

type Adapter interface {
	Provider
	ConnectionChecker
}

type CatalogReader interface {
	ReadCatalog(context.Context, ConnectionConfig, Credentials) (Snapshot, error)
}

// Deal export and reconciliation are independent of catalog access.
type DealExporter interface {
	CreateDeal(context.Context, Credentials, Deal) (ExternalID, error)
}

type DealReconciler interface {
	FindDeals(context.Context, Credentials, string) ([]ExternalID, error)
}

type Deal struct {
	ExternalKey  string
	BrandOrderID int64
	Total        Money
}

// ReservedProvider has no transport or operations. It allows older installations
// to read connection metadata before the actual adapter is enabled.
type ReservedProvider ProviderID

func (p ReservedProvider) Provider() ProviderID { return ProviderID(p) }

// Registry is initialized explicitly by callers and is read-only after construction.
type Registry struct{ adapters map[ProviderID]Provider }

func NewRegistry(adapters ...Provider) (Registry, error) {
	registry := Registry{adapters: make(map[ProviderID]Provider, len(adapters))}
	for _, adapter := range adapters {
		if adapter == nil {
			return Registry{}, &Error{Code: InvalidConfig}
		}
		id := adapter.Provider()
		if _, exists := registry.adapters[id]; id == "" || exists {
			return Registry{}, &Error{Code: InvalidConfig}
		}
		registry.adapters[id] = adapter
	}
	return registry, nil
}

func (r Registry) Lookup(id ProviderID) (Provider, bool) {
	adapter, exists := r.adapters[id]
	return adapter, exists
}

func (r Registry) Checker(id ProviderID) (Adapter, bool) {
	a, ok := r.adapters[id].(Adapter)
	return a, ok
}

func (r Registry) Catalog(id ProviderID) (CatalogReader, bool) {
	a, ok := r.adapters[id].(CatalogReader)
	return a, ok
}
