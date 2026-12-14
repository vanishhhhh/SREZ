package handler

import (
	"bytes"
	"encoding/json"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/entities"
	"srez/internal/usecase"
)

func (h *Handler) SetOrders(orders *usecase.Orders) { h.orders = orders }

func (h *Handler) ordersReady(c *gin.Context) {
	if h.orders == nil {
		c.AbortWithStatusJSON(503, errorResponse{"orders unavailable"})
		return
	}
	c.Next()
}

type orderLineResponse struct {
	ProductVariantID int64  `json:"product_variant_id"`
	ProductID        int64  `json:"product_id"`
	BrandID          int64  `json:"brand_id"`
	ProductName      string `json:"product_name"`
	Color            string `json:"color"`
	Size             string `json:"size"`
	Quantity         int64  `json:"quantity"`
	UnitPriceKopecks int64  `json:"unit_price_kopecks"`
	SubtotalKopecks  int64  `json:"subtotal_kopecks"`
}
type orderResponse struct {
	ID           int64               `json:"id"`
	Status       string              `json:"status"`
	TotalKopecks int64               `json:"total_kopecks"`
	CreatedAt    time.Time           `json:"created_at"`
	CancelBefore time.Time           `json:"cancel_before"`
	CancelledAt  *time.Time          `json:"cancelled_at"`
	ExpiredAt    *time.Time          `json:"expired_at"`
	Items        []orderLineResponse `json:"items"`
}

func orderDTO(order entities.Order) orderResponse {
	result := orderResponse{ID: order.ID(), Status: order.Status(), TotalKopecks: order.TotalKopecks(), CreatedAt: order.CreatedAt(), CancelBefore: order.CancelBefore(), CancelledAt: order.CancelledAt(), ExpiredAt: order.ExpiredAt(), Items: make([]orderLineResponse, 0, len(order.Lines()))}
	for _, line := range order.Lines() {
		// The immutable entity validates the product and total on create/restore.
		amount, _ := entities.LineTotal(line.UnitPriceKopecks, line.Quantity)
		result.Items = append(result.Items, orderLineResponse{ProductVariantID: line.ProductVariantID, ProductID: line.ProductID, BrandID: line.BrandID, ProductName: line.ProductName, Color: line.Color, Size: line.Size, Quantity: line.Quantity, UnitPriceKopecks: line.UnitPriceKopecks, SubtotalKopecks: amount})
	}
	return result
}
func (h *Handler) checkout(c *gin.Context) {
	body, ok := readJSONBody(c)
	if !ok {
		return
	}
	var input struct {
		Delivery   *entities.Delivery `json:"delivery"`
		QuoteToken string             `json:"quote_token"`
	}
	shape := any(input)
	if !commerceV2(c) {
		shape = struct {
			Delivery *entities.Delivery `json:"delivery"`
		}{}
	}
	if !bytes.HasPrefix(bytes.TrimSpace(body), []byte("{")) || checkCanonicalJSON(body, shape) != nil || json.Unmarshal(body, &input) != nil {
		shoppingHTTPError(c, usecase.ErrDeliveryInvalid)
		return
	}
	var raw struct {
		Delivery json.RawMessage `json:"delivery"`
	}
	// The canonical decoder has already validated the full object and its keys.
	if err := json.Unmarshal(body, &raw); err != nil {
		shoppingHTTPError(c, usecase.ErrDeliveryInvalid)
		return
	}
	if len(raw.Delivery) > 0 {
		if input.Delivery == nil {
			shoppingHTTPError(c, usecase.ErrDeliveryInvalid)
			return
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw.Delivery, &fields); err != nil {
			shoppingHTTPError(c, usecase.ErrDeliveryInvalid)
			return
		}
		for _, value := range fields {
			if bytes.Equal(value, []byte("null")) {
				shoppingHTTPError(c, usecase.ErrDeliveryInvalid)
				return
			}
		}
	}
	var order *entities.Order
	var err error
	if commerceV2(c) {
		headers := c.Request.Header.Values("Idempotency-Key")
		if len(headers) != 1 {
			commerceError(c, entities.ErrInvalidValue)
			return
		}
		order, err = h.orders.CheckoutWithQuote(c.Request.Context(), actor(c), input.Delivery, input.QuoteToken, headers[0])
	} else {
		order, err = h.orders.CheckoutWithDelivery(c.Request.Context(), actor(c), input.Delivery)
	}
	if err != nil {
		commerceError(c, err)
		return
	}
	h.writeBuyerOrder(c, 201, *order)
}

func (h *Handler) ordersList(c *gin.Context) {
	orders, err := h.orders.List(c.Request.Context(), actor(c))
	if err != nil {
		shoppingHTTPError(c, err)
		return
	}
	if commerceV2(c) {
		codes, err := h.orders.PromotionCodes(c.Request.Context(), actor(c), 0)
		if err != nil {
			commerceError(c, err)
			return
		}
		result := make([]gin.H, 0, len(orders))
		for _, order := range orders {
			result = append(result, buyerOrderV2(order, codes[order.ID()]))
		}
		c.JSON(200, result)
		return
	}
	result := make([]orderResponse, 0, len(orders))
	for _, order := range orders {
		if order.DiscountKopecks() != 0 {
			commerceError(c, usecase.ErrPricingVersion)
			return
		}
		result = append(result, orderDTO(order))
	}
	c.JSON(200, result)
}
func (h *Handler) order(c *gin.Context) {
	id, ok := resourceID(c)
	if !ok {
		return
	}
	order, err := h.orders.Get(c.Request.Context(), actor(c), id)
	if err != nil {
		shoppingHTTPError(c, err)
		return
	}
	h.writeBuyerOrder(c, 200, *order)
}

func (h *Handler) cancelOrder(c *gin.Context) {
	id, ok := resourceID(c)
	if !ok || !emptyAction(c) {
		return
	}
	order, err := h.orders.CancelWithPricingVersion(c.Request.Context(), actor(c), id, commerceV2(c))
	if err != nil {
		commerceError(c, err)
		return
	}
	h.writeBuyerOrder(c, 200, *order)
}
