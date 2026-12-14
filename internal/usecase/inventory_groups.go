package usecase

import (
	"context"
	"slices"
	"strings"

	"srez/internal/entities"
)

type InventoryGroupQuery struct {
	InventoryQuery
	ColorID int64
	Back    bool
}

type InventoryGroup struct {
	ProductID   int64              `db:"product_id" json:"product_id"`
	ColorID     int64              `db:"product_color_id" json:"product_color_id"`
	ProductName string             `db:"product_name" json:"product_name"`
	Color       string             `db:"color" json:"color"`
	Count       int64              `db:"size_count" json:"size_count"`
	Available   string             `db:"available" json:"available"`
	Active      int64              `db:"active_count" json:"active_count"`
	HasZero     bool               `db:"has_zero" json:"has_zero"`
	Low         bool               `db:"low_stock" json:"low_stock"`
	Revision    string             `db:"revision" json:"revision"`
	Sizes       []InventoryVariant `db:"-" json:"sizes,omitempty"`
}

type InventoryGroupPage struct {
	InventoryPage[InventoryGroup]
	Previous string `json:"previous_cursor"`
	Filtered bool   `json:"filtered"`
}

// Negative cursor namespaces keep group and size anchors separate from legacy variant/history cursors.
func (m *Management) InventoryGroups(ctx context.Context, user, brand, color int64, q InventoryQuery, cursor string) (page InventoryGroupPage, err error) {
	if !validStockFilters(q) || color < 0 {
		return page, entities.ErrInvalidValue
	}
	page.Filtered = q.Search != "" || q.LowOnly || q.Reconciliation != ""
	anchor, back := strings.CutPrefix(cursor, "prev.")
	if back && (anchor == "" || color != 0) {
		return page, entities.ErrInvalidValue
	}
	scope := -color - 1
	q.AfterID, err = inventoryAnchor(brand, scope, anchor, q.Limit)
	if err != nil {
		return
	}
	err = m.brand(ctx, user, brand, inventoryRead, func(tx ManagementTx, _ *entities.Brand) error {
		page.Items, err = tx.ListInventoryGroups(ctx, InventoryGroupQuery{InventoryQuery: q, ColorID: color, Back: back})
		return err
	})
	if err != nil || len(page.Items) == 0 {
		return
	}
	if color != 0 {
		sizes := page.Items[0].Sizes
		// A concurrent deletion can leave the requested slice empty.
		if len(sizes) == 0 {
			page.Items = page.Items[:0]
			return
		}
		if len(sizes) > q.Limit {
			page.NextCursor = inventoryCursor(brand, scope, sizes[q.Limit-1].ID)
			page.Items[0].Sizes = sizes[:q.Limit]
		}
		return
	}
	more := len(page.Items) > q.Limit
	if more {
		page.Items = page.Items[:q.Limit]
	}
	if back {
		slices.Reverse(page.Items)
	}
	if back || more {
		page.NextCursor = inventoryCursor(brand, scope, page.Items[len(page.Items)-1].ColorID)
	}
	if (back && more) || (!back && cursor != "") {
		page.Previous = "prev." + inventoryCursor(brand, scope, page.Items[0].ColorID)
	}
	return
}
