package handler

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"srez/internal/entities"
	"srez/internal/usecase"
)

func (h *Handler) commerceRoutes(x *authHTTP) {
	r := h.router.Group("/v2", x.bearer, h.ordersReady)
	r.GET("/cart", h.commerceCart)
	r.POST("/cart/items", h.shoppingReady, h.addCartItem)
	r.PATCH("/cart/items/:id", h.shoppingReady, h.setCartItem)
	r.DELETE("/cart/items/:id", h.shoppingReady, h.removeCartItem)
	r.PUT("/cart/promocodes", h.choosePromotion)
	r.DELETE("/cart/promocodes/:id", h.removePromotion)
	r.POST("/orders", h.checkout)
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		r.Handle(method, "/checkout-operation", h.checkoutOperation)
	}
	r.GET("/orders", h.ordersList)
	r.GET("/orders/:id", h.order)
	r.POST("/orders/:id/cancel", h.cancelOrder)
	r.GET("/workspace/brands/:id/orders", h.managementReady, h.brandOrders)
	r.GET("/workspace/brands/:id/orders/:order_id", h.managementReady, h.brandOrder)
}
func commerceV2(c *gin.Context) bool { return strings.HasPrefix(c.FullPath(), "/v2/") }
func moneyText(n int64) string       { return strconv.FormatInt(n, 10) }
func pricing(gross, discount int64) gin.H {
	return gin.H{"gross_kopecks": moneyText(gross), "discount_kopecks": moneyText(discount), "net_kopecks": moneyText(gross - discount)}
}

type brandPricing struct {
	gross, discount int64
	code, name      string
}

func quoteResponse(q *usecase.Quote) gin.H {
	items := make([]gin.H, 0, len(q.Cart.Items))
	brands := map[int64]brandPricing{}
	for _, line := range q.Cart.Items {
		discount := int64(0)
		var product gin.H
		if p := line.Product; p != nil {
			discount = q.Discounts[p.VariantID]
			b := brands[p.BrandID]
			b.name = p.BrandName
			b.gross += line.SubtotalKopecks
			b.discount += discount
			brands[p.BrandID] = b
			product = gin.H{"product_id": p.ProductID, "brand_id": p.BrandID, "name": p.Name, "color": p.Color, "size": p.Size,
				"preview_image_url": p.PreviewImageURL, "unit_price_kopecks": moneyText(p.UnitPriceKopecks)}
		}
		dto := pricing(line.SubtotalKopecks, discount)
		dto["id"], dto["product_variant_id"], dto["quantity"], dto["availability"], dto["product"] = line.ID, line.VariantID, line.Quantity, line.Availability, product
		items = append(items, dto)
	}
	promos := make([]gin.H, 0, len(q.Promotions))
	for _, p := range q.Promotions {
		dto := pricing(p.Eligible, p.Discount)
		dto["brand_name"] = p.BrandName
		dto["id"], dto["brand_id"], dto["code"], dto["reason"] = p.ID, p.BrandID, p.Code, p.Reason
		promos = append(promos, dto)
	}
	total := pricing(q.Cart.TotalKopecks, q.Discount)
	total["items"], total["brands"], total["promocodes"] = items, brandPricingDTO(brands), promos
	total["quote_token"], total["block"], total["currency"] = q.Token, q.Block, "RUB"
	return total
}
func brandPricingDTO(brands map[int64]brandPricing) map[int64]gin.H {
	result := make(map[int64]gin.H, len(brands))
	for id, b := range brands {
		dto := pricing(b.gross, b.discount)
		if b.name != "" {
			dto["name"] = b.name
		}
		if b.code != "" {
			dto["code"] = b.code
		}
		result[id] = dto
	}
	return result
}
func writeCommerceQuote(c *gin.Context, q *usecase.Quote, err error) {
	if err != nil {
		commerceError(c, err)
		return
	}
	c.JSON(http.StatusOK, quoteResponse(q))
}
func commerceError(c *gin.Context, err error) {
	var changed *usecase.QuoteChanged
	switch {
	case errors.As(err, &changed):
		c.JSON(http.StatusConflict, gin.H{"error": "quote_changed", "quote": quoteResponse(changed.Quote)})
	case errors.Is(err, usecase.ErrPricingVersion), errors.Is(err, usecase.ErrFirstPurchasePending), errors.Is(err, usecase.ErrPromoReplacement), errors.Is(err, usecase.ErrConflict):
		c.JSON(http.StatusConflict, errorResponse{err.Error()})
	case errors.Is(err, usecase.ErrPromoCheckoutDisabled):
		c.JSON(http.StatusServiceUnavailable, errorResponse{"promocode checkout unavailable"})
	case errors.Is(err, usecase.ErrPromoUnavailable):
		c.JSON(http.StatusConflict, errorResponse{"promocode unavailable"})
	case errors.Is(err, usecase.ErrPromoBudget):
		c.Header("Retry-After", "60")
		c.JSON(http.StatusTooManyRequests, errorResponse{"promocode rate limit"})
	default:
		shoppingHTTPError(c, err)
	}
}
func (h *Handler) commerceCart(c *gin.Context) {
	q, err := h.orders.QuoteCart(c.Request.Context(), actor(c))
	writeCommerceQuote(c, q, err)
}
func (h *Handler) choosePromotion(c *gin.Context) {
	var request struct {
		Code    string `json:"code"`
		Replace int64  `json:"replace_promocode_id"`
	}
	if !readPromoBody(c, &request) {
		return
	}
	if request.Replace < 0 {
		commerceError(c, entities.ErrInvalidValue)
		return
	}
	q, err := h.orders.ChoosePromotion(c.Request.Context(), actor(c), c.ClientIP(), request.Code, request.Replace, 0)
	writeCommerceQuote(c, q, err)
}
func (h *Handler) removePromotion(c *gin.Context) {
	id, ok := resourceID(c)
	if !ok || !withoutRequestBody(c) {
		return
	}
	q, err := h.orders.ChoosePromotion(c.Request.Context(), actor(c), "", "", 0, id)
	writeCommerceQuote(c, q, err)
}
func buyerOrderV2(order entities.Order, codes map[int64]string) gin.H {
	brands := map[int64]brandPricing{}
	lines := order.Lines()
	items := make([]gin.H, 0, len(lines))
	for _, line := range lines {
		gross, _ := entities.LineTotal(line.UnitPriceKopecks, line.Quantity)
		b := brands[line.BrandID]
		b.gross += gross
		b.discount += line.DiscountKopecks
		b.code = codes[line.BrandID]
		b.name = line.BrandName
		brands[line.BrandID] = b
		dto := pricing(gross, line.DiscountKopecks)
		dto["product_variant_id"], dto["product_id"], dto["brand_id"] = line.ProductVariantID, line.ProductID, line.BrandID
		dto["unit_price_kopecks"], dto["quantity"] = moneyText(line.UnitPriceKopecks), line.Quantity
		if line.ImageURL != "" {
			dto["image_url"] = line.ImageURL
		}
		dto["product_name"], dto["color"], dto["size"] = line.ProductName, line.Color, line.Size
		items = append(items, dto)
	}
	result := pricing(order.TotalKopecks()+order.DiscountKopecks(), order.DiscountKopecks())
	result["id"], result["status"], result["currency"] = order.ID(), order.Status(), "RUB"
	result["created_at"], result["cancel_before"] = order.CreatedAt(), order.CancelBefore()
	result["cancelled_at"], result["expired_at"] = order.CancelledAt(), order.ExpiredAt()
	result["brands"], result["items"] = brandPricingDTO(brands), items
	return result
}
func (h *Handler) writeBuyerOrder(c *gin.Context, status int, order entities.Order) {
	if !commerceV2(c) {
		if order.DiscountKopecks() != 0 {
			commerceError(c, usecase.ErrPricingVersion)
			return
		}
		c.JSON(status, orderDTO(order))
		return
	}
	codes, err := h.orders.PromotionCodes(c.Request.Context(), actor(c), order.ID())
	if err != nil {
		commerceError(c, err)
		return
	}
	c.JSON(status, buyerOrderV2(order, codes[order.ID()]))
}
