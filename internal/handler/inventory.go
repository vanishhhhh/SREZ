package handler

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/entities"
	"srez/internal/usecase"
)

func inventoryQuery(raw string, filters bool) (q usecase.InventoryQuery, cursor string, err error) {
	q.Limit = 20
	values, err := url.ParseQuery(raw)
	if err != nil {
		return q, "", entities.ErrInvalidValue
	}
	for key, values := range values {
		if len(values) != 1 {
			return q, "", entities.ErrInvalidValue
		}
		value := values[0]
		switch {
		case key == "limit":
			limit, err := positiveOrderParam(value)
			if err != nil || limit > 50 {
				return q, "", entities.ErrInvalidValue
			}
			q.Limit = int(limit)
		case key == "cursor":
			cursor = value
		case filters && key == "q":
			q.Search = strings.TrimSpace(value)
		case filters && key == "reconciliation":
			q.Reconciliation = value
		case filters && key == "low_stock" && (value == "true" || value == "false"):
			q.LowOnly = value == "true"
		default:
			return q, "", entities.ErrInvalidValue
		}
	}
	return q, cursor, nil
}

func (h *Handler) inventoryVariants(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	q, cursor, err := inventoryQuery(c.Request.URL.RawQuery, true)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	page, err := h.management.InventoryVariants(ctx, actor(c), brand, q, cursor)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}

func (h *Handler) inventoryVariant(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	id, err := positiveOrderParam(c.Param("variant_id"))
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	item, err := h.management.InventoryVariant(ctx, actor(c), brand, id)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, item)
}

func (h *Handler) inventoryMovements(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	id, err := positiveOrderParam(c.Param("variant_id"))
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	q, cursor, err := inventoryQuery(c.Request.URL.RawQuery, false)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	page, err := h.management.InventoryHistory(ctx, actor(c), brand, id, q.Limit, cursor)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}

func inventoryCommandIDs(c *gin.Context) (brand, variant int64, ok bool) {
	brand, ok = resourceID(c)
	if !ok {
		return
	}
	var err error
	variant, err = positiveOrderParam(c.Param("variant_id"))
	if err != nil {
		managementHTTPError(c, err)
		return brand, 0, false
	}
	c.Header("Cache-Control", "no-store")
	return brand, variant, true
}

func (h *Handler) inventoryReconciliation(c *gin.Context) {
	brand, variant, ok := inventoryCommandIDs(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	result, err := h.management.InventoryReconciliation(ctx, actor(c), brand, variant)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

func (h *Handler) approveInventory(c *gin.Context) {
	brand, variant, ok := inventoryCommandIDs(c)
	if !ok {
		return
	}
	var input struct {
		Physical      *int64 `json:"on_hand"`
		Snapshot      string `json:"snapshot"`
		Reason        string `json:"reason_code"`
		ConfirmHeld   bool   `json:"confirm_held"`
		ConfirmOrders bool   `json:"confirm_orders"`
		ConfirmDelta  bool   `json:"confirm_delta"`
	}
	if !decodeUserRequest(c, &input) {
		return
	}
	if input.Physical == nil {
		managementHTTPError(c, entities.ErrInvalidValue)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	applied, err := h.management.ApproveInventory(ctx, actor(c), usecase.InventoryApproval{
		Command: entities.InventoryCommand{BrandID: brand, VariantID: variant, Quantity: *input.Physical,
			Action: entities.InventoryInitialize, Reason: input.Reason, SourceKey: c.GetHeader("Idempotency-Key")},
		Snapshot: input.Snapshot, ConfirmHeld: input.ConfirmHeld, ConfirmOrders: input.ConfirmOrders, ConfirmDelta: input.ConfirmDelta,
	})
	inventoryMutationResult(c, applied, err)
}

func (h *Handler) adjustInventory(c *gin.Context) {
	brand, variant, ok := inventoryCommandIDs(c)
	if !ok {
		return
	}
	var input struct {
		Quantity *int64                   `json:"quantity"`
		Version  int64                    `json:"expected_version"`
		Action   entities.InventoryAction `json:"action"`
		Reason   string                   `json:"reason_code"`
	}
	if !decodeUserRequest(c, &input) {
		return
	}
	if input.Quantity == nil {
		managementHTTPError(c, entities.ErrInvalidValue)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	applied, err := h.management.AdjustInventory(ctx, actor(c), entities.InventoryCommand{
		BrandID: brand, VariantID: variant, Quantity: *input.Quantity, ExpectedVersion: input.Version,
		Action: input.Action, Reason: input.Reason, SourceKey: c.GetHeader("Idempotency-Key"),
	})
	inventoryMutationResult(c, applied, err)
}

func inventoryMutationResult(c *gin.Context, applied bool, err error) {
	switch {
	case errors.Is(err, usecase.ErrInventoryReviewChanged):
		c.JSON(http.StatusConflict, errorResponse{Error: "Остатки или резервы изменились. Обновите сверку и подтвердите её заново."})
	case errors.Is(err, usecase.ErrInventoryDrainRequired):
		c.JSON(http.StatusConflict, errorResponse{Error: "Сначала урегулируйте действующие резервы и подтверждённые обязательства по заказам."})
	case err != nil:
		managementHTTPError(c, err)
	default:
		c.JSON(http.StatusOK, gin.H{"applied": applied})
	}
}
func (h *Handler) inventoryGroups(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	q, cursor, err := inventoryQuery(c.Request.URL.RawQuery, true)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	var color int64
	if raw := c.Param("color_id"); raw != "" {
		color, err = positiveOrderParam(raw)
		if err != nil {
			managementHTTPError(c, err)
			return
		}
	}
	page, err := h.management.InventoryGroups(ctx, actor(c), brand, color, q, cursor)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}
