package moysklad

import (
	"context"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"srez/internal/integration"
)

type collection struct {
	Meta struct {
		Offset *int
		Limit  *int
		Size   *int
	}
	Rows []catalogRow
}

func (a *Adapter) walk(ctx context.Context, budget *requestBudget, token, path string, archived bool, consume func(catalogRow, time.Time) error) error {
	filter := "archived=" + strconv.FormatBool(archived)
	page := integration.Pagination{Limit: a.pageSize, Total: -1}
	seenPages := make(map[string]struct{})
	for {
		if budget.pages >= maxPages {
			return failure(integration.ResourceLimitExceeded)
		}
		budget.pages++
		query := url.Values{
			"filter": {filter},
			"limit":  {strconv.Itoa(page.Limit)},
			"offset": {strconv.Itoa(page.Offset)},
		}
		var response collection
		if err := a.get(ctx, budget, token, path, query, &response); err != nil {
			return err
		}
		meta := response.Meta
		if meta.Offset == nil || meta.Limit == nil || meta.Size == nil || response.Rows == nil {
			return failure(integration.InvalidResponse)
		}
		if *meta.Size < 0 || *meta.Offset != page.Offset || *meta.Limit != page.Limit ||
			(page.Total >= 0 && page.Total != *meta.Size) {
			return failure(integration.PaginationInconsistency)
		}
		if page.Total < 0 && *meta.Size > maxRows-budget.rows {
			return failure(integration.ResourceLimitExceeded)
		}
		page.Total = *meta.Size
		if page.Total < page.Offset || len(response.Rows) != min(page.Limit, page.Total-page.Offset) {
			return failure(integration.PaginationInconsistency)
		}
		if err := budget.addRows(len(response.Rows)); err != nil {
			return err
		}
		observedAt := time.Now().UTC()
		ids := make([]string, 0, len(response.Rows))
		for _, row := range response.Rows {
			if row.Archived == nil || !uuid(row.ID) {
				return failure(integration.InvalidResponse)
			}
			if *row.Archived != archived {
				return failure(integration.PaginationInconsistency)
			}
			ids = append(ids, string(row.ID))
			if err := consume(row, observedAt); err != nil {
				return err
			}
		}
		slices.Sort(ids)
		key := strings.Join(ids, ",")
		if _, seen := seenPages[key]; seen {
			return failure(integration.PaginationInconsistency)
		}
		seenPages[key] = struct{}{}

		page.Offset += len(response.Rows)
		if page.Offset == page.Total {
			return nil
		}
	}
}

func (a *Adapter) readAssortment(ctx context.Context, budget *requestBudget, cfg integration.ConnectionConfig, token string) ([]integration.Product, []integration.Offer, error) {
	var products []integration.Product
	productIndex := make(map[integration.ExternalID]int)
	for _, archived := range []bool{false, true} {
		err := a.walk(ctx, budget, token, productsPath, archived, func(row catalogRow, observedAt time.Time) error {
			product, err := row.product(cfg, observedAt)
			if err != nil {
				return err
			}
			if index, exists := productIndex[product.ID]; exists {
				previous := products[index]
				previous.ObservedAt = observedAt
				if !reflect.DeepEqual(previous, product) {
					return failure(integration.PaginationInconsistency)
				}
				return nil
			}
			productIndex[product.ID] = len(products)
			products = append(products, product)
			return nil
		})
		if err != nil {
			return nil, nil, err
		}
	}

	var offers []integration.Offer
	offerIndex := make(map[integration.ExternalID]int)
	hasVariants := make(map[integration.ExternalID]bool)
	for _, archived := range []bool{false, true} {
		err := a.walk(ctx, budget, token, variantsPath, archived, func(row catalogRow, observedAt time.Time) error {
			offer, err := row.offer(cfg, observedAt)
			if err != nil {
				return err
			}
			if _, found := productIndex[offer.ParentID]; !found {
				return failure(integration.PaginationInconsistency)
			}
			if _, exists := productIndex[offer.ID]; exists {
				return failure(integration.PaginationInconsistency)
			}
			if index, exists := offerIndex[offer.ID]; exists {
				previous := offers[index]
				previous.ObservedAt = observedAt
				if !reflect.DeepEqual(previous, offer) {
					return failure(integration.PaginationInconsistency)
				}
				return nil
			}
			offerIndex[offer.ID] = len(offers)
			hasVariants[offer.ParentID] = true
			offers = append(offers, offer)
			return nil
		})
		if err != nil {
			return nil, nil, err
		}
	}
	for _, product := range products {
		if !hasVariants[product.ID] {
			offers = append(offers, integration.Offer{
				ID: product.ID, ParentID: product.ID, Kind: integration.Standalone,
				SKU: product.SKU, Name: product.Name, Description: product.Description,
				Archived: product.Archived, UpdatedAt: product.UpdatedAt,
				ObservedAt: product.ObservedAt, Price: product.Price,
			})
		}
	}
	return products, offers, nil
}
