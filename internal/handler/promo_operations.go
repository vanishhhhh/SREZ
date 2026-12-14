package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

func promoOperationAction(c *gin.Context) (string, string) {
	key := c.GetHeader("Idempotency-Key")
	switch c.Request.Method {
	case http.MethodPost:
		return "begin", ""
	case http.MethodDelete:
		if id := c.GetHeader("X-Operation-Result"); id != "" {
			return "ack", key + "/" + id
		}
		return "clear", key
	default:
		return "read", ""
	}
}

func (h *Handler) checkoutOperation(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	action, key := promoOperationAction(c)
	result, err := h.orders.CheckoutOperation(c.Request.Context(), actor(c), action, key)
	if err != nil {
		commerceError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

func (h *Handler) campaignOperation(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	action, key := promoOperationAction(c)
	result, err := h.management.CampaignOperation(c.Request.Context(), actor(c), brand, action, key)
	if err != nil {
		promoHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}
