package handler

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"srez/internal/payments"
)

func (h *Handler) SetPayments(service *payments.Service, operator string) {
	h.payments = service
	if service == nil {
		return
	}
	h.router.POST("/payments/yookassa/webhook", h.yooWebhook)
	if operator != "" {
		expected := sha256.Sum256([]byte("Bearer " + operator))
		h.router.POST("/internal/payments/orders/:id/refunds", func(c *gin.Context) {
			given := sha256.Sum256([]byte(c.GetHeader("Authorization")))
			if subtle.ConstantTimeCompare(given[:], expected[:]) != 1 {
				c.Status(http.StatusNotFound)
				return
			}
			id, ok := resourceID(c)
			if !ok {
				return
			}
			var input struct {
				Amount *int64 `json:"amount_kopecks"`
			}
			if !decodeUserRequest(c, &input) {
				return
			}
			amount := int64(0)
			if input.Amount != nil {
				if *input.Amount <= 0 {
					paymentError(c, payments.ErrConflict)
					return
				}
				amount = *input.Amount
			}
			if err := service.Refund(c.Request.Context(), id, c.GetHeader("Idempotency-Key"), amount); err != nil {
				paymentError(c, err)
				return
			}
			c.Status(http.StatusAccepted)
		})
	}
}

func paymentError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, payments.ErrNotFound):
		c.JSON(http.StatusNotFound, errorResponse{"payment not found"})
	case errors.Is(err, payments.ErrConflict):
		c.JSON(http.StatusConflict, errorResponse{"payment action unavailable"})
	case errors.Is(err, payments.ErrManual):
		c.JSON(http.StatusConflict, errorResponse{"payment needs reconciliation"})
	default:
		c.JSON(http.StatusServiceUnavailable, errorResponse{"payment temporarily unavailable"})
	}
}
func (h *Handler) paymentView(c *gin.Context) {
	id, ok := resourceID(c)
	if !ok {
		return
	}
	c.Header("Cache-Control", "no-store")
	if h.payments == nil {
		if _, err := h.orders.Get(c.Request.Context(), actor(c), id); err != nil {
			shoppingHTTPError(c, err)
			return
		}
		c.JSON(200, payments.View{})
		return
	}
	view, err := h.payments.View(c.Request.Context(), actor(c), id)
	if err != nil {
		paymentError(c, err)
		return
	}
	c.JSON(200, view)
}
func (h *Handler) paymentMutation(c *gin.Context, cancel bool) {
	id, ok := resourceID(c)
	if !ok || !emptyAction(c) {
		return
	}
	c.Header("Cache-Control", "no-store")
	if h.payments == nil {
		c.Status(http.StatusNotFound)
		return
	}
	action := h.payments.Begin
	if cancel {
		action = h.payments.Cancel
	}
	view, err := action(c.Request.Context(), actor(c), id)
	if err != nil {
		paymentError(c, err)
		return
	}
	c.JSON(200, view)
}
func (h *Handler) yooWebhook(c *gin.Context) {
	var envelope struct {
		Type   string `json:"type"`
		Event  string `json:"event"`
		Object struct {
			ID string `json:"id"`
		} `json:"object"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
	if json.NewDecoder(c.Request.Body).Decode(&envelope) != nil || envelope.Type != "notification" || envelope.Object.ID == "" {
		c.Status(http.StatusBadRequest)
		return
	}
	// Current status from the authenticated provider, never the incoming JSON,
	// is the authority for payment, refund and order changes.
	if err := h.payments.Notify(c.Request.Context(), envelope.Event, envelope.Object.ID); err != nil {
		if errors.Is(err, payments.ErrConflict) {
			c.Status(http.StatusBadRequest)
			return
		}
		c.Status(http.StatusServiceUnavailable)
		return
	}
	c.Status(http.StatusOK)
}
