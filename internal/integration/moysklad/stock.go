package moysklad

import (
	"bytes"
	"context"
	"encoding/json"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"time"

	"srez/internal/integration"
)

const stockBatch = 50

type stockRow struct {
	AssortmentID integration.ExternalID
	StoreID      json.RawMessage
	FreeStock    json.RawMessage
}

type stockKey struct {
	offer integration.ExternalID
	store integration.ExternalID
}

func (a *Adapter) readStock(ctx context.Context, budget *requestBudget, cfg integration.ConnectionConfig, token string, offers []integration.Offer) ([]integration.StockObservation, error) {
	if len(offers) > maxRows/len(cfg.Stores) {
		return nil, failure(integration.ResourceLimitExceeded)
	}
	stores := make([]string, len(cfg.Stores))
	for i, store := range cfg.Stores {
		stores[i] = string(store)
	}
	observations := make([]integration.StockObservation, 0, len(offers)*len(stores))
	for start := 0; start < len(offers); start += stockBatch {
		batch := offers[start:min(start+stockBatch, len(offers))]
		ids := make([]string, len(batch))
		kinds := make(map[integration.ExternalID]integration.OfferKind, len(batch))
		for i, offer := range batch {
			ids[i] = string(offer.ID)
			kinds[offer.ID] = offer.Kind
		}
		query := url.Values{
			"filter":          {"assortmentId=" + strings.Join(ids, ",") + ";storeId=" + strings.Join(stores, ",")},
			"stockType":       {"freeStock"},
			"include":         {"zeroLines"},
			"withRecalculate": {"true"},
		}
		var rows []stockRow
		if err := a.get(ctx, budget, token, stockPath, query, &rows); err != nil {
			return nil, err
		}
		if err := budget.addRows(len(rows)); err != nil {
			return nil, err
		}
		observedAt := time.Now().UTC()
		seen := make(map[stockKey]integration.StockObservation, len(rows))
		for _, row := range rows {
			kind, known := kinds[row.AssortmentID]
			if !known {
				return nil, failure(integration.InvalidResponse)
			}
			observation, err := row.observation(kind, observedAt)
			if err != nil {
				return nil, err
			}
			if observation.StoreID != "" && !slices.Contains(cfg.Stores, observation.StoreID) {
				continue
			}
			key := stockKey{row.AssortmentID, observation.StoreID}
			if old, exists := seen[key]; exists {
				if !reflect.DeepEqual(old, observation) {
					return nil, failure(integration.PaginationInconsistency)
				}
				continue
			}
			seen[key] = observation
			observations = append(observations, observation)
		}
		for _, offer := range batch {
			for _, store := range cfg.Stores {
				if _, exists := seen[stockKey{offer.ID, store}]; !exists {
					observations = append(observations, integration.StockObservation{
						OfferID: offer.ID, OfferKind: offer.Kind, StoreID: store,
						Kind: integration.FreeStock, State: integration.StockMissing, ObservedAt: observedAt,
					})
				}
			}
		}
		if len(observations) > maxRows {
			return nil, failure(integration.ResourceLimitExceeded)
		}
	}
	return observations, nil
}

func (r stockRow) observation(kind integration.OfferKind, observedAt time.Time) (integration.StockObservation, error) {
	observation := integration.StockObservation{
		OfferID: r.AssortmentID, OfferKind: kind, Kind: integration.FreeStock, ObservedAt: observedAt,
	}
	if len(r.StoreID) == 0 || len(r.FreeStock) == 0 {
		return observation, failure(integration.InvalidResponse)
	}
	unallocated := bytes.Equal(r.StoreID, []byte("null"))
	if !unallocated && (json.Unmarshal(r.StoreID, &observation.StoreID) != nil || !uuid(observation.StoreID)) {
		return observation, failure(integration.InvalidResponse)
	}
	observation.State = integration.StockUnavailable
	if !bytes.Equal(r.FreeStock, []byte("null")) {
		quantity, ok := decimal(r.FreeStock)
		if !ok {
			return observation, failure(integration.InvalidResponse)
		}
		observation.Quantity = &quantity
		observation.State = integration.StockObserved
		if strings.HasPrefix(string(quantity), "-") {
			observation.State = integration.StockNegative
		}
	}
	if unallocated {
		observation.State = integration.StockUnallocated
	}
	return observation, nil
}
