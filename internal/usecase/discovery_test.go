package usecase

import (
	"testing"
	"time"
)

func TestDiscoveryValidation(t *testing.T) {
	now := time.Now()
	e := DiscoveryEvent{ID: "0123456789abcdef0123456789abcdef", Request: "0123456789abcdef0123456789abcdef", Type: "product_impression", Version: 1, Product: 1, Source: "search", Sort: "relevance", Position: 1, At: now.UnixMilli()}
	if !e.valid(now) {
		t.Fatal(e)
	}
	for _, kind := range []string{"cart_added", "cart_removed", "favorite_added", "favorite_removed", "purchase_confirmed", "purchase_refunded"} {
		bad := e
		bad.Type = kind
		if bad.valid(now) {
			t.Fatal(kind)
		}
	}
	for _, change := range []func(*DiscoveryEvent){
		func(b *DiscoveryEvent) { b.At = now.Add(-11 * time.Minute).UnixMilli() }, func(b *DiscoveryEvent) { b.At = now.Add(2 * time.Minute).UnixMilli() },
		func(b *DiscoveryEvent) { b.Version++ }, func(b *DiscoveryEvent) { b.ID = "invalid" }, func(b *DiscoveryEvent) { b.Product = 0 }, func(b *DiscoveryEvent) { b.Position = 0 }, func(b *DiscoveryEvent) { b.Source = "catalog" },
	} {
		bad := e
		change(&bad)
		if bad.valid(now) {
			t.Fatal(bad)
		}
	}
	if RecordDiscovery(t.Context(), nil, 1, "", make([]DiscoveryEvent, 21)) != ErrDiscoveryInput {
		t.Fatal("oversized batch")
	}
}
