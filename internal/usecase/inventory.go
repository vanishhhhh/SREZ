package usecase

import (
	"context"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"srez/internal/entities"
)

const InventoryLowStockThreshold = 5

type InventoryQuery struct {
	Search, Reconciliation string
	LowOnly                bool
	Limit                  int
	AfterID                int64
}

type InventoryVariant struct {
	ID             int64  `db:"id" json:"id"`
	ProductID      int64  `db:"product_id" json:"product_id"`
	ProductName    string `db:"product_name" json:"product_name"`
	Color          string `db:"color" json:"color"`
	Size           string `db:"size" json:"size"`
	SKU            string `db:"sku" json:"sku"`
	Available      int64  `db:"available" json:"available"`
	OnHand         *int64 `db:"on_hand" json:"on_hand"`
	Held           *int64 `db:"held" json:"held"`
	Allocated      *int64 `db:"allocated" json:"allocated"`
	Version        *int64 `db:"version" json:"version"`
	Reconciliation string `db:"reconciliation" json:"reconciliation"`
	LowStock       bool   `db:"low_stock" json:"low_stock"`
}

type InventoryMovement struct {
	ID        int64     `db:"id" json:"id"`
	Kind      string    `db:"kind" json:"kind"`
	OnHand    int64     `db:"on_hand_delta" json:"on_hand_delta"`
	Held      int64     `db:"held_delta" json:"held_delta"`
	Allocated int64     `db:"allocated_delta" json:"allocated_delta"`
	ActorKind string    `db:"actor_kind" json:"actor_kind"`
	Reason    string    `db:"reason_code" json:"reason_code"`
	CreatedAt time.Time `db:"created_at" json:"created_at"`
}

type InventoryPage[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"next_cursor"`
}

func inventoryAnchor(brand, variant int64, cursor string, limit int) (int64, error) {
	if limit < 1 || limit > 50 || len(cursor) > 96 {
		return 0, entities.ErrInvalidValue
	}
	if cursor == "" {
		return 0, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	key := fmt.Sprintf("%d:%d:", brand, variant)
	anchor, ok := strings.CutPrefix(string(raw), key)
	id, parseErr := strconv.ParseInt(anchor, 10, 64)
	if err != nil || !ok || parseErr != nil || id <= 0 {
		return 0, entities.ErrInvalidValue
	}
	return id, nil
}

func inventoryCursor(brand, variant, lastID int64) string {
	return base64.RawURLEncoding.EncodeToString(fmt.Appendf(nil, "%d:%d:%d", brand, variant, lastID))
}

func (m *Management) InventoryVariants(ctx context.Context, user, brand int64, query InventoryQuery, cursor string) (page InventoryPage[InventoryVariant], err error) {
	if !validStockFilters(query) {
		return page, entities.ErrInvalidValue
	}
	query.AfterID, err = inventoryAnchor(brand, 0, cursor, query.Limit)
	if err != nil {
		return
	}
	err = m.brand(ctx, user, brand, inventoryRead, func(tx ManagementTx, _ *entities.Brand) error {
		page.Items, err = tx.ListInventoryVariants(ctx, query)
		return err
	})
	if err == nil && len(page.Items) > query.Limit {
		page.Items = page.Items[:query.Limit]
		page.NextCursor = inventoryCursor(brand, 0, page.Items[query.Limit-1].ID)
	}
	return
}

func (m *Management) InventoryVariant(ctx context.Context, user, brand, variant int64) (item InventoryVariant, err error) {
	err = m.brand(ctx, user, brand, inventoryRead, func(tx ManagementTx, _ *entities.Brand) error {
		item, err = tx.ReadInventoryVariant(ctx, variant)
		return err
	})
	return
}

func (m *Management) InventoryHistory(ctx context.Context, user, brand, variant int64, limit int, cursor string) (page InventoryPage[InventoryMovement], err error) {
	after, err := inventoryAnchor(brand, variant, cursor, limit)
	if err != nil {
		return page, err
	}
	err = m.brand(ctx, user, brand, inventoryRead, func(tx ManagementTx, _ *entities.Brand) error {
		if _, e := tx.ReadInventoryVariant(ctx, variant); e != nil {
			return e
		}
		page.Items, err = tx.ListInventoryMovements(ctx, variant, after, limit+1)
		return err
	})
	if err == nil && len(page.Items) > limit {
		page.Items = page.Items[:limit]
		page.NextCursor = inventoryCursor(brand, variant, page.Items[limit-1].ID)
	}
	return
}

func validStockFilters(query InventoryQuery) bool {
	if len(query.Search) > 320 || !utf8.ValidString(query.Search) || utf8.RuneCountInString(query.Search) > 80 ||
		strings.ContainsRune(query.Search, 0) || (query.Reconciliation != "" && query.Reconciliation != "active" && query.Reconciliation != "unreconciled") {
		return false
	}
	return true
}
