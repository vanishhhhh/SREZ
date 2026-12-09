package moysklad

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"srez/internal/integration"
)

const ProviderID integration.ProviderID = "moysklad"

const (
	storesPath     = "/entity/store/"
	currencyPath   = "/entity/currency/"
	productsPath   = "/entity/product"
	variantsPath   = "/entity/variant"
	priceTypesPath = "/context/companysettings/pricetype"
	stockPath      = "/report/stock/bystore/current"

	maxStores = 20
	maxRows   = 50000
	maxPages  = 256
)

var (
	uuidPattern   = regexp.MustCompile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
	bearerPattern = regexp.MustCompile("^[-a-zA-Z0-9._~+/]+=*$")
)

type Adapter struct {
	origin      url.URL
	http        *http.Client
	inflight    chan struct{}
	catalog     chan struct{}
	interval    time.Duration
	nextRequest time.Time // Protected by inflight.
	pageSize    int
}

var _ integration.Adapter = (*Adapter)(nil)

func New() *Adapter {
	return &Adapter{
		origin:   url.URL{Scheme: "https", Host: host},
		http:     newHTTPClient(productionTransport()),
		inflight: make(chan struct{}, 1),
		catalog:  make(chan struct{}, 1),
		interval: minInterval,
		pageSize: 100,
	}
}

func (*Adapter) Provider() integration.ProviderID { return ProviderID }

func (a *Adapter) CheckConnection(ctx context.Context, cfg integration.ConnectionConfig, credentials integration.Credentials) (integration.ConnectionIdentity, error) {
	token := credentials.BearerToken()
	if err := a.validate(cfg, token); err != nil {
		return integration.ConnectionIdentity{}, err
	}
	cfg.Stores = slices.Clone(cfg.Stores)
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	return a.check(ctx, &requestBudget{}, cfg, token)
}

func (a *Adapter) ReadCatalog(ctx context.Context, cfg integration.ConnectionConfig, credentials integration.Credentials) (integration.Snapshot, error) {
	token := credentials.BearerToken()
	if err := a.validate(cfg, token); err != nil {
		return integration.Snapshot{}, err
	}
	if cfg.ExpectedAccount == "" || cfg.PriceType == "" {
		return integration.Snapshot{}, failure(integration.InvalidConfig)
	}
	cfg.Stores = slices.Clone(cfg.Stores)
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	select {
	case a.catalog <- struct{}{}:
		defer func() { <-a.catalog }()
	case <-ctx.Done():
		return integration.Snapshot{}, transportError(ctx, ctx.Err(), integration.ProviderUnavailable)
	}
	budget := &requestBudget{}
	startedAt := time.Now().UTC()
	identity, err := a.check(ctx, budget, cfg, token)
	if err != nil {
		return integration.Snapshot{}, err
	}
	products, offers, err := a.readAssortment(ctx, budget, cfg, token)
	if err != nil {
		return integration.Snapshot{}, err
	}
	stock, err := a.readStock(ctx, budget, cfg, token, offers)
	if err != nil {
		return integration.Snapshot{}, err
	}
	if err := ctx.Err(); err != nil {
		return integration.Snapshot{}, transportError(ctx, err, integration.ProviderUnavailable)
	}
	return integration.Snapshot{
		Identity: identity, StartedAt: startedAt, FinishedAt: time.Now().UTC(),
		PriceType: cfg.PriceType, CurrencyID: cfg.CurrencyID,
		Products: paginate(products, a.pageSize),
		Offers:   paginate(offers, a.pageSize),
		Stock:    paginate(stock, a.pageSize),
	}, nil
}

func paginate[T any](rows []T, size int) []integration.Page[T] {
	var pages []integration.Page[T]
	offset := 0
	for batch := range slices.Chunk(rows, size) {
		pages = append(pages, integration.Page[T]{
			Pagination: integration.Pagination{Offset: offset, Limit: size, Total: len(rows)},
			Rows:       batch,
		})
		offset += len(batch)
	}
	return pages
}

func uuid[T ~string](s T) bool { return len(s) == 36 && uuidPattern.MatchString(string(s)) }

func (a *Adapter) validate(cfg integration.ConnectionConfig, token string) error {
	hasPriceConfig := cfg.PriceType != "" || cfg.CurrencyID != ""
	if a == nil || a.http == nil || len(cfg.Stores) == 0 ||
		(hasPriceConfig && (!uuid(cfg.PriceType) || !uuid(cfg.CurrencyID))) ||
		(cfg.ExpectedAccount != "" && !uuid(cfg.ExpectedAccount)) {
		return failure(integration.InvalidConfig)
	}
	if len(cfg.Stores) > maxStores {
		return failure(integration.ResourceLimitExceeded)
	}
	if len(token) < 16 || len(token) > 2048 || !bearerPattern.MatchString(token) {
		return failure(integration.InvalidCredentials)
	}
	if strings.Contains(string(cfg.ExpectedAccount), token) ||
		strings.Contains(string(cfg.PriceType), token) || strings.Contains(string(cfg.CurrencyID), token) {
		return failure(integration.InvalidConfig)
	}
	seen := make(map[integration.ExternalID]struct{}, len(cfg.Stores))
	for _, id := range cfg.Stores {
		if _, exists := seen[id]; !uuid(id) || exists || strings.Contains(string(id), token) {
			return failure(integration.InvalidConfig)
		}
		seen[id] = struct{}{}
	}
	return nil
}

func (a *Adapter) check(ctx context.Context, budget *requestBudget, cfg integration.ConnectionConfig, token string) (integration.ConnectionIdentity, error) {
	account := cfg.ExpectedAccount
	for _, id := range cfg.Stores {
		var store struct {
			ID        integration.ExternalID
			AccountID integration.AccountID
			Archived  *bool
		}
		if err := a.get(ctx, budget, token, storesPath+string(id), nil, &store); err != nil {
			return integration.ConnectionIdentity{}, err
		}
		if err := budget.addRows(1); err != nil {
			return integration.ConnectionIdentity{}, err
		}
		if store.ID != id || !uuid(store.AccountID) || store.Archived == nil {
			return integration.ConnectionIdentity{}, failure(integration.InvalidResponse)
		}
		if account != "" && store.AccountID != account {
			return integration.ConnectionIdentity{}, failure(integration.AccountMismatch)
		}
		if *store.Archived {
			return integration.ConnectionIdentity{}, failure(integration.InvalidConfig)
		}
		account = store.AccountID
	}
	var priceTypes []integration.PriceType
	if err := a.get(ctx, budget, token, priceTypesPath, nil, &priceTypes); err != nil {
		return integration.ConnectionIdentity{}, err
	}
	if err := budget.addRows(len(priceTypes)); err != nil {
		return integration.ConnectionIdentity{}, err
	}
	if len(priceTypes) == 0 || len(priceTypes) > 100 {
		return integration.ConnectionIdentity{}, failure(integration.InvalidResponse)
	}
	seen := make(map[integration.ExternalID]struct{}, len(priceTypes))
	for _, item := range priceTypes {
		if _, exists := seen[item.ID]; !uuid(item.ID) || !requiredText(item.Name, 255) || exists {
			return integration.ConnectionIdentity{}, failure(integration.InvalidResponse)
		}
		seen[item.ID] = struct{}{}
	}
	identity := integration.ConnectionIdentity{Provider: ProviderID, Account: account, Stores: cfg.Stores, PriceTypes: priceTypes}
	if cfg.PriceType == "" {
		return identity, nil
	}
	if _, found := seen[cfg.PriceType]; !found {
		return integration.ConnectionIdentity{}, failure(integration.InvalidConfig)
	}

	// Sale prices reference a currency UUID. Resolve the configured UUID once
	// to verify RUB before accepting any amounts for this connection.
	var currency struct {
		ID      integration.ExternalID
		ISOCode integration.Currency
	}
	if err := a.get(ctx, budget, token, currencyPath+string(cfg.CurrencyID), nil, &currency); err != nil {
		return integration.ConnectionIdentity{}, err
	}
	if err := budget.addRows(1); err != nil {
		return integration.ConnectionIdentity{}, err
	}
	if currency.ID != cfg.CurrencyID || currency.ISOCode == "" {
		return integration.ConnectionIdentity{}, failure(integration.InvalidResponse)
	}
	if currency.ISOCode != integration.RUB {
		return integration.ConnectionIdentity{}, failure(integration.UnsupportedCurrency)
	}
	return identity, nil
}

func (b *requestBudget) addRows(count int) error {
	if count > maxRows-b.rows {
		return failure(integration.ResourceLimitExceeded)
	}
	b.rows += count
	return nil
}
