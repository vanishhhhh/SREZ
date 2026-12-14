package handler

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/entities"
	"srez/internal/usecase"
)

func shipmentIDs(c *gin.Context) (brand, order int64, ok bool) {
	c.Header("Cache-Control", "no-store")
	brand, ok = resourceID(c)
	if !ok {
		return
	}
	var err error
	order, err = positiveOrderParam(c.Param("order_id"))
	if err != nil {
		managementHTTPError(c, err)
		return brand, 0, false
	}
	return
}
func shipmentResult(c *gin.Context, payload any, err error) {
	if errors.Is(err, usecase.ErrFulfillmentIneligible) {
		c.JSON(http.StatusConflict, errorResponse{"fulfillment eligibility or evidence unavailable"})
		return
	}
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, payload)
}
func (h *Handler) shipmentView(c *gin.Context) {
	brand, id, ok := shipmentIDs(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	result, err := h.management.ShipmentView(ctx, actor(c), brand, id)
	shipmentResult(c, result, err)
}
func (h *Handler) saveShipment(c *gin.Context) {
	brand, id, ok := shipmentIDs(c)
	if !ok {
		return
	}
	var input struct {
		Carrier  string `json:"carrier"`
		Tracking string `json:"tracking"`
		Version  *int64 `json:"expected_version"`
	}
	if !decodeUserRequest(c, &input) {
		return
	}
	if input.Version == nil {
		managementHTTPError(c, entities.ErrInvalidValue)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	applied, err := h.management.SaveShipment(ctx, actor(c), brand, id, usecase.Shipment{Carrier: input.Carrier, Tracking: input.Tracking, Version: *input.Version}, c.GetHeader("Idempotency-Key"))
	shipmentResult(c, gin.H{"applied": applied}, err)
}
func (h *Handler) shipmentTransition(c *gin.Context) {
	brand, id, ok := shipmentIDs(c)
	if !ok {
		return
	}
	var input struct {
		Action   entities.FulfillmentAction `json:"action"`
		Version  *int64                     `json:"expected_version"`
		Attested bool                       `json:"attested"`
	}
	if !decodeUserRequest(c, &input) {
		return
	}
	if input.Version == nil || !input.Attested {
		managementHTTPError(c, entities.ErrInvalidValue)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	applied, err := h.management.AttestShipmentTransition(ctx, actor(c), entities.FulfillmentCommand{
		BrandID: brand, BrandOrderID: id, ExpectedVersion: *input.Version, Action: input.Action, SourceKey: c.GetHeader("Idempotency-Key"),
	})
	shipmentResult(c, gin.H{"applied": applied}, err)
}
func (h *Handler) shipmentLegacy(c *gin.Context) {
	brand, id, ok := shipmentIDs(c)
	if !ok {
		return
	}
	var input struct {
		Variant   int64  `json:"variant_id"`
		Evidence  string `json:"evidence_id"`
		Reason    string `json:"reason"`
		Version   *int64 `json:"expected_version"`
		Confirmed bool   `json:"confirmed"`
	}
	if !decodeUserRequest(c, &input) {
		return
	}
	if !input.Confirmed || input.Version == nil || *input.Version != 0 {
		managementHTTPError(c, entities.ErrInvalidValue)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	applied, err := h.management.ResolveShipmentLegacy(ctx, actor(c), entities.LegacyFulfillmentResolution{
		BrandID: brand, BrandOrderID: id, VariantID: input.Variant, Reason: input.Reason, Evidence: input.Evidence, SourceKey: c.GetHeader("Idempotency-Key"),
	})
	shipmentResult(c, gin.H{"applied": applied}, err)
}
func (h *Handler) shipmentRecipient(c *gin.Context) {
	brand, id, ok := shipmentIDs(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	if c.Request.Method == http.MethodPost {
		var input struct {
			Version   int64 `json:"expected_version"`
			Confirmed bool  `json:"confirmed"`
		}
		if !decodeUserRequest(c, &input) {
			return
		}
		key := c.GetHeader("Idempotency-Key")
		if !input.Confirmed || key == "" {
			managementHTTPError(c, entities.ErrInvalidValue)
			return
		}
		_, err := h.management.ShipmentRecipient(ctx, actor(c), brand, id, input.Version, key)
		shipmentResult(c, gin.H{"authorized": true}, err)
		return
	}
	recipient, err := h.management.ShipmentRecipient(ctx, actor(c), brand, id, 0, "")
	shipmentResult(c, recipient, err)
}
