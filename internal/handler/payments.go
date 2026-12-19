package handler

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/payments"
)

func (h *Handler) SetPayments(service *payments.Service, operator string) {
	h.payments = service
	if service == nil {
		return
	}
	budget := webhookBudget{slots: make(chan struct{}, 8)}
	h.router.POST("/payments/yookassa/webhook", budget.allow, h.yooWebhook)
	if operator != "" {
		expected := sha256.Sum256([]byte(operator))
		h.refundGatewayKey = &expected
	}
}

func (h *Handler) paymentOperatorRoutes(auth *authHTTP) {
	if h.refundGatewayKey == nil || h.payments == nil {
		return
	}
	h.router.POST("/internal/payments/orders/:id/refunds", func(c *gin.Context) {
		given := sha256.Sum256([]byte(c.GetHeader("X-Srez-Refund-Gateway")))
		if subtle.ConstantTimeCompare(given[:], h.refundGatewayKey[:]) != 1 {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}
		c.Next()
	}, auth.bearer, func(c *gin.Context) {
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
		if err := h.payments.OperatorRefund(c.Request.Context(), actor(c), id, c.GetHeader("Idempotency-Key"), amount); err != nil {
			paymentError(c, err)
			return
		}
		c.Status(http.StatusAccepted)
	})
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
	action := h.payments.ForOrigin(c.GetHeader("Origin")).Begin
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
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	if err := h.payments.Notify(ctx, envelope.Event, envelope.Object.ID); err != nil {
		if errors.Is(err, payments.ErrConflict) {
			c.Status(http.StatusBadRequest)
			return
		}
		c.Status(http.StatusServiceUnavailable)
		return
	}
	c.Status(http.StatusOK)
}

// Budget is shared by all sources in this process. It is intentionally not
// keyed by forwarded IP: YooKassa can multiplex retries through shared proxies.
type webhookBudget struct {
	mu       sync.Mutex
	window   time.Time
	admitted int
	slots    chan struct{}
}

func (b *webhookBudget) take(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if now.Sub(b.window) >= time.Second {
		b.window, b.admitted = now, 0
	}
	if b.admitted >= 32 {
		return false
	}
	b.admitted++
	return true
}
func (b *webhookBudget) allow(c *gin.Context) {
	select {
	case b.slots <- struct{}{}:
		defer func() { <-b.slots }()
	default:
		c.Header("Retry-After", "1")
		c.AbortWithStatus(http.StatusTooManyRequests)
		return
	}
	if !b.take(time.Now()) {
		c.Header("Retry-After", "1")
		c.AbortWithStatus(http.StatusTooManyRequests)
		return
	}
	c.Next()
}
