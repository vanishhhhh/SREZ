package moysklad

import (
	"context"
	"net/url"
	"strconv"

	"srez/internal/integration"
)

const (
	storeListPath    = "/entity/store"
	currencyListPath = "/entity/currency"
)

func (a *Adapter) Discover(ctx context.Context, credentials integration.Credentials) (integration.ConnectionOptions, error) {
	var options integration.ConnectionOptions
	token := credentials.BearerToken()
	if len(token) < 16 || len(token) > 2048 || !bearerPattern.MatchString(token) {
		return options, failure(integration.InvalidCredentials)
	}
	budget := &requestBudget{}
	stores, err := a.discoveryRows(ctx, budget, token, storeListPath, "archived=false")
	if err != nil {
		return options, err
	}
	options.Stores = make([]integration.StoreOption, 0, len(stores))
	for _, store := range stores {
		options.Stores = append(options.Stores, integration.StoreOption{ID: store.ID, Name: store.Name})
	}
	options.Account = budget.account
	if len(options.Stores) == 0 {
		return options, failure(integration.InvalidConfig)
	}
	options.PriceTypes, err = a.discoverPriceTypes(ctx, budget, token)
	if err != nil {
		return options, err
	}
	currencies, err := a.discoveryRows(ctx, budget, token, currencyListPath, "")
	if err != nil {
		return options, err
	}
	for _, currency := range currencies {
		if currency.ISOCode == integration.RUB {
			options.RUBCurrencies = append(options.RUBCurrencies, currency.ID)
		}
	}
	if len(options.RUBCurrencies) == 0 {
		return options, failure(integration.UnsupportedCurrency)
	}
	return options, nil
}

func (a *Adapter) discoverPriceTypes(ctx context.Context, budget *requestBudget, token string) ([]integration.PriceType, error) {
	var rows []integration.PriceType
	if err := a.get(ctx, budget, token, priceTypesPath, nil, &rows); err != nil {
		return nil, err
	}
	if len(rows) == 0 || len(rows) > 100 {
		return nil, failure(integration.InvalidResponse)
	}
	if err := budget.addRows(len(rows)); err != nil {
		return nil, err
	}
	seen := make(map[integration.ExternalID]bool, len(rows))
	for _, row := range rows {
		if !uuid(row.ID) || !requiredText(row.Name, 255) || seen[row.ID] {
			return nil, failure(integration.InvalidResponse)
		}
		seen[row.ID] = true
	}
	return rows, nil
}

type discoveryRow struct {
	ID        integration.ExternalID
	Name      string
	AccountID integration.AccountID
	Archived  *bool
	ISOCode   integration.Currency
}

func (a *Adapter) discoveryRows(ctx context.Context, budget *requestBudget, token, path, filter string) ([]discoveryRow, error) {
	const pageSize = 100
	var rows []discoveryRow
	seen := make(map[integration.ExternalID]bool)
	total := -1
	for len(rows) != total {
		query := url.Values{"limit": {"100"}, "offset": {strconv.Itoa(len(rows))}}
		if filter != "" {
			query.Set("filter", filter)
		}
		var page struct {
			Meta struct{ Offset, Size, Limit *int }
			Rows []discoveryRow
		}
		if err := a.get(ctx, budget, token, path, query, &page); err != nil {
			return nil, err
		}
		if page.Meta.Offset == nil || page.Meta.Size == nil || page.Meta.Limit == nil || page.Rows == nil ||
			*page.Meta.Offset != len(rows) || *page.Meta.Limit != pageSize || *page.Meta.Size < len(rows) ||
			(total >= 0 && *page.Meta.Size != total) {
			return nil, failure(integration.InvalidResponse)
		}
		total = *page.Meta.Size
		if total > 500 {
			return nil, failure(integration.ResourceLimitExceeded)
		}
		if len(page.Rows) != min(pageSize, total-len(rows)) {
			return nil, failure(integration.PaginationInconsistency)
		}
		if err := budget.addRows(len(page.Rows)); err != nil {
			return nil, err
		}
		for _, row := range page.Rows {
			if !uuid(row.ID) || seen[row.ID] {
				return nil, failure(integration.PaginationInconsistency)
			}
			if path == storeListPath {
				if row.Archived == nil || *row.Archived || !uuid(row.AccountID) || !requiredText(row.Name, 255) {
					return nil, failure(integration.InvalidResponse)
				}
				if budget.account != "" && budget.account != row.AccountID {
					return nil, failure(integration.AccountMismatch)
				}
				budget.account = row.AccountID
			}
			seen[row.ID] = true
		}
		rows = append(rows, page.Rows...)
	}
	return rows, nil
}
