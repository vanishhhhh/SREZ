package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"srez/internal/entities"
	"srez/internal/usecase"
)

func (h *Handler) SetAddressSuggestions(s *usecase.AddressSuggestions) { h.addressSuggestions = s }
func (h *Handler) suggestAddress(c *gin.Context) {
	if h.addressSuggestions == nil {
		c.JSON(http.StatusServiceUnavailable, errorResponse{"address suggestions unavailable"})
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
	var request struct {
		Kind  string `json:"kind"`
		Query string `json:"query"`
		Scope string `json:"city_scope"`
	}
	if !decodeUserRequest(c, &request) {
		return
	}
	rows, err := h.addressSuggestions.Lookup(c.Request.Context(), actor(c), c.ClientIP(), request.Kind, request.Query, request.Scope)
	switch {
	case errors.Is(err, entities.ErrInvalidValue):
		c.JSON(400, errorResponse{"invalid address suggestion input"})
	case errors.Is(err, usecase.ErrAddressLimited):
		c.Header("Retry-After", "60")
		c.JSON(429, errorResponse{"address suggestion budget exhausted"})
	case err != nil:
		c.JSON(503, errorResponse{"address suggestions unavailable"})
	default:
		c.JSON(200, gin.H{"suggestions": rows})
	}
}
