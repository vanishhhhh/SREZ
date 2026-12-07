package entities

import (
	"math"
	"testing"
)

func TestInventoryCoreBalanceLimits(t *testing.T) {
	command := InventoryCommand{BrandID: 1, VariantID: 2, SourceKey: "10000000-0000-4000-8000-000000000001", Reason: "test_count"}
	for _, test := range []struct {
		name     string
		balance  InventoryBalance
		action   InventoryAction
		state    string
		quantity int64
	}{
		{"stock overflow", InventoryBalance{OnHand: math.MaxInt64, Version: 1}, InventoryReplenish, "", 1},
		{"version overflow", InventoryBalance{OnHand: 1, Version: math.MaxInt64}, InventoryCorrect, "", 1},
		{"correction below commitments", InventoryBalance{OnHand: 8, Held: 4, Allocated: 2, Version: 1}, InventoryCorrect, "", 5},
		{"reserve beyond available", InventoryBalance{OnHand: 1, Held: 1, Version: 1}, InventoryReserve, "", 1},
		{"allocate released hold", InventoryBalance{OnHand: 3, Held: 2, Version: 1}, InventoryAllocate, "released", 1},
		{"consume twice", InventoryBalance{OnHand: 3, Allocated: 1, Version: 1}, InventoryConsume, "consumed", 1},
		{"nonpositive replenishment", InventoryBalance{Version: 1}, InventoryRestock, "", -1},
	} {
		t.Run(test.name, func(t *testing.T) {
			cmd := command
			cmd.Action, cmd.ExpectedVersion, cmd.Quantity = test.action, test.balance.Version, test.quantity
			if cmd.UsesObligation() {
				cmd.OrderItemID = 3
			}
			got, _, err := test.balance.Transition(cmd, test.state)
			if err == nil || got != test.balance {
				t.Fatalf("invalid transition changed balance: %+v, %v", got, err)
			}
		})
	}
}
