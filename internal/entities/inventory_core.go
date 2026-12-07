package entities

import (
	"math"
	"regexp"
)

type InventoryAction string

const (
	InventoryInitialize       InventoryAction = "initial_count"
	InventoryReplenish        InventoryAction = "replenishment"
	InventoryCorrect          InventoryAction = "correction"
	InventoryReserve          InventoryAction = "reservation"
	InventoryRelease          InventoryAction = "release"
	InventoryAllocate         InventoryAction = "allocation"
	InventoryReleaseAllocated InventoryAction = "allocation_release"
	InventoryConsume          InventoryAction = "shipment_handover"
	InventoryRestock          InventoryAction = "return_receipt"
)

type InventoryCommand struct {
	BrandID, VariantID, OrderItemID int64
	ExpectedVersion, Quantity       int64
	SourceKey, Reason               string
	Action                          InventoryAction
}

var inventorySource = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
var inventoryReason = regexp.MustCompile(`^[a-z][a-z0-9_]{0,47}$`)

func (c InventoryCommand) Validate() error {
	if c.BrandID <= 0 || c.VariantID <= 0 || c.OrderItemID < 0 ||
		!inventorySource.MatchString(c.SourceKey) || !inventoryReason.MatchString(c.Reason) || c.Quantity < 0 {
		return ErrInvalidValue
	}
	switch c.Action {
	case InventoryInitialize, InventoryCorrect:
	case InventoryReplenish, InventoryRestock, InventoryReserve, InventoryRelease, InventoryAllocate, InventoryReleaseAllocated, InventoryConsume:
		if c.Quantity == 0 {
			return ErrInvalidValue
		}
	default:
		return ErrInvalidValue
	}
	if (c.OrderItemID > 0) != c.UsesObligation() ||
		(c.Action == InventoryInitialize && c.ExpectedVersion != 0) ||
		(c.Action != InventoryInitialize && c.ExpectedVersion <= 0) {
		return ErrInvalidValue
	}
	return nil
}

func (c InventoryCommand) UsesObligation() bool {
	switch c.Action {
	case InventoryReserve, InventoryRelease, InventoryAllocate, InventoryReleaseAllocated, InventoryConsume:
		return true
	}
	return false
}

type InventoryBalance struct {
	OnHand    int64 `db:"on_hand"`
	Held      int64 `db:"held"`
	Allocated int64 `db:"allocated"`
	Version   int64 `db:"version"`
}

// Transition computes the balance and next obligation state. An empty state
// means no obligation exists for the order item.
func (b InventoryBalance) Transition(c InventoryCommand, state string) (InventoryBalance, string, error) {
	if err := c.Validate(); err != nil {
		return b, state, err
	}
	if (c.Action == InventoryInitialize && b != (InventoryBalance{})) || b.Version != c.ExpectedVersion || b.Version == math.MaxInt64 || !b.valid() {
		return b, state, ErrInvalidValue
	}
	next := b
	next.Version++
	q := c.Quantity
	switch c.Action {
	case InventoryInitialize, InventoryCorrect:
		next.OnHand = q
	case InventoryReplenish, InventoryRestock:
		if q > math.MaxInt64-b.OnHand {
			return b, state, ErrInvalidValue
		}
		next.OnHand += q
	case InventoryReserve:
		if state != "" || q > b.OnHand-b.Held-b.Allocated {
			return b, state, ErrInvalidValue
		}
		next.Held += q
		state = "held"
	case InventoryRelease, InventoryAllocate:
		if state != "held" || q > b.Held {
			return b, state, ErrInvalidValue
		}
		next.Held -= q
		state = "released"
		if c.Action == InventoryAllocate {
			next.Allocated += q
			state = "allocated"
		}
	case InventoryReleaseAllocated, InventoryConsume:
		if state != "allocated" || q > b.Allocated {
			return b, state, ErrInvalidValue
		}
		next.Allocated -= q
		state = "released"
		if c.Action == InventoryConsume {
			next.OnHand -= q
			state = "consumed"
		}
	}
	if !next.valid() {
		return b, "", ErrInvalidValue
	}
	return next, state, nil
}

func (b InventoryBalance) valid() bool {
	return b.OnHand >= 0 && b.Held >= 0 && b.Held <= b.OnHand &&
		b.Allocated >= 0 && b.Allocated <= b.OnHand-b.Held
}
