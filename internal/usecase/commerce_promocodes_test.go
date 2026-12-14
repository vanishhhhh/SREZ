package usecase

import (
	"testing"
	"time"
)

func TestCommerceQuoteAuthenticatesOwnerPriceAndExpiry(t *testing.T) {
	orders := NewOrders(nil)
	orders.ConfigureCommerce([]byte("synthetic-commerce-quote-key"))
	q := &Quote{Cart: &Cart{TotalKopecks: 1000}}
	now := time.Unix(1_000_000, 0)
	digest, err := quoteDigest(q)
	if err != nil {
		t.Fatal(err)
	}
	token := orders.quoteToken(7, now.Add(time.Minute).Unix(), digest)
	for _, tc := range []struct {
		name    string
		actor   int64
		at      time.Time
		gross   int64
		matches bool
	}{
		{"accepted", 7, now, 1000, true},
		{"different buyer", 8, now, 1000, false},
		{"changed gross", 7, now, 1001, false},
		{"expires exactly at deadline", 7, now.Add(time.Minute), 1000, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q.Cart.TotalKopecks = tc.gross
			ok, err := orders.quoteMatches(tc.actor, token, tc.at, q)
			if err != nil || ok != tc.matches {
				t.Fatalf("quote matched=%t err=%v", ok, err)
			}
		})
	}
}
