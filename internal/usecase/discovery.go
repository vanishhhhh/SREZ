package usecase

import (
	"context"
	"errors"
	"regexp"
	"time"
)

const DiscoveryBatchLimit = 20

type DiscoveryEvent struct {
	ID       string `json:"event_id"`
	Type     string `json:"event_type"`
	Version  int    `json:"schema_version"`
	At       int64  `json:"occurred_at_ms"`
	Product  int64  `json:"product_id"`
	Request  string `json:"request_id"`
	Source   string `json:"source"`
	Position int    `json:"position"`
	Sort     string `json:"sort"`
}

type DiscoveryStore interface {
	InsertTelemetry(context.Context, int64, string, []DiscoveryEvent) error
}

var ErrDiscoveryInput = errors.New("invalid discovery batch")
var discoveryID = regexp.MustCompile("^[0-9a-f]{32}$")

func (e DiscoveryEvent) valid(now time.Time) bool {
	if e.Version != 1 || !discoveryID.MatchString(e.ID) || !discoveryID.MatchString(e.Request) || e.Product <= 0 || e.At < now.Add(-10*time.Minute).UnixMilli() || e.At > now.Add(time.Minute).UnixMilli() {
		return false
	}
	switch e.Type {
	case "product_impression", "product_click", "product_view":
	default:
		return false
	}
	if e.Source == "direct" {
		return e.Type == "product_view" && e.Position == 0 && e.Sort == ""
	}
	if (e.Source != "catalog" && e.Source != "search") || e.Position < 1 || e.Position > 10000000 {
		return false
	}
	switch e.Sort {
	case "recommended", "price_asc", "price_desc", "newest", "oldest", "id_asc":
		return true
	case "relevance":
		return e.Source == "search"
	}
	return false
}

func RecordDiscovery(ctx context.Context, store DiscoveryStore, user int64, guest string, events []DiscoveryEvent) error {
	if len(events) == 0 || len(events) > DiscoveryBatchLimit || user < 0 || (user == 0 && !discoveryID.MatchString(guest)) || (user > 0 && guest != "") {
		return ErrDiscoveryInput
	}
	now := time.Now()
	for _, e := range events {
		if !e.valid(now) {
			return ErrDiscoveryInput
		}
	}
	return store.InsertTelemetry(ctx, user, guest, events)
}
