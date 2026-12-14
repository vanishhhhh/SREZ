package handler

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/entities"
	"srez/internal/usecase"
)

func positiveOrderParam(raw string) (int64, error) {
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n <= 0 {
		return 0, entities.ErrInvalidValue
	}
	return n, nil
}

func parseBrandOrderQuery(raw string) (usecase.BrandOrderQuery, error) {
	query := usecase.BrandOrderQuery{Limit: 20}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return query, entities.ErrInvalidValue
	}
	for key, list := range values {
		if len(list) != 1 {
			return query, entities.ErrInvalidValue
		}
		value := list[0]
		switch key {
		case "limit":
			n, e := positiveOrderParam(value)
			if e != nil || n > 50 {
				return query, entities.ErrInvalidValue
			}
			query.Limit = int(n)
		case "number":
			query.Number, err = positiveOrderParam(value)
		case "q":
			query.Search = strings.TrimSpace(value)
		case "cursor":
			query.Cursor = value
		case "lifecycle":
			switch value {
			case "", "unpaid", "paid", "cancelled", "expired":
				query.Lifecycle = value
			default:
				return query, entities.ErrInvalidValue
			}
		case "payment_state":
			switch value {
			case "", "unpaid", "pending", "paid", "refund_pending", "partially_refunded", "refunded", "manual_review":
				query.PaymentState = value
			default:
				return query, entities.ErrInvalidValue
			}
		case "from", "until":
			if value == "" {
				continue
			}
			day, e := time.Parse(time.DateOnly, value)
			if e != nil {
				return query, entities.ErrInvalidValue
			}
			if key == "from" {
				query.From = &day
			} else {
				query.Until = &day
			}
		default:
			return query, entities.ErrInvalidValue
		}
		if err != nil {
			return query, err
		}
	}
	return query, nil
}

func (h *Handler) brandOrders(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	q, err := parseBrandOrderQuery(c.Request.URL.RawQuery)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	items, cursor, err := h.management.BrandOrders(ctx, actor(c), brand, q)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	if commerceV2(c) {
		out := make([]gin.H, 0, len(items))
		for _, order := range items {
			out = append(out, brandOrderV2(order))
		}
		c.JSON(200, gin.H{"orders": out, "next_cursor": cursor})
		return
	}
	for _, order := range items {
		if order.Discount != 0 {
			commerceError(c, usecase.ErrPricingVersion)
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"orders": items, "next_cursor": cursor})
}

func (h *Handler) brandOrder(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	id, err := positiveOrderParam(c.Param("order_id"))
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	values, err := url.ParseQuery(c.Request.URL.RawQuery)
	var after int64
	if err != nil || len(values) > 1 || (len(values) == 1 && len(values["after_item"]) != 1) {
		managementHTTPError(c, entities.ErrInvalidValue)
		return
	}
	if len(values) == 1 {
		after, err = positiveOrderParam(values.Get("after_item"))
		if err != nil {
			managementHTTPError(c, err)
			return
		}
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	order, items, err := h.management.BrandOrder(ctx, actor(c), brand, id, after)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	var next int64
	if len(items) > 100 {
		items = items[:100]
		next = items[len(items)-1].ID
	}
	if commerceV2(c) {
		out := make([]gin.H, 0, len(items))
		for _, item := range items {
			dto := pricing(item.Subtotal, item.Discount)
			dto["id"], dto["product_name"], dto["color"], dto["size"] = item.ID, item.Name, item.Color, item.Size
			dto["quantity"], dto["unit_price_kopecks"], dto["image_url"] = item.Quantity, moneyText(item.UnitPrice), item.ImageURL
			out = append(out, dto)
		}
		c.JSON(200, gin.H{"order": brandOrderV2(order), "items": out, "next_item": next})
		return
	}
	if order.Discount != 0 {
		commerceError(c, usecase.ErrPricingVersion)
		return
	}
	c.JSON(http.StatusOK, gin.H{"order": order, "items": items, "next_item": next})
}

func brandOrderV2(order usecase.BrandOrder) gin.H {
	dto := pricing(order.Total+order.Discount, order.Discount)
	dto["id"], dto["created_at"], dto["lifecycle"] = order.ID, order.CreatedAt, order.Lifecycle
	dto["payment_state"], dto["sandbox"] = order.PaymentState, order.Sandbox
	dto["cancelled_at"], dto["expired_at"], dto["paid_recorded_at"] = order.CancelledAt, order.ExpiredAt, order.PaidAt
	if order.PromoCode != "" {
		dto["promo_code"] = order.PromoCode
	}
	return dto
}
