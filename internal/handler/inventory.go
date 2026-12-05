package handler

import (
	"context"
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
