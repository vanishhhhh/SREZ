package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/usecase"
)

func (h *Handler) brandDashboard(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	period, err := usecase.ParseDashboardRange(c.Query("from"), c.Query("until"), time.Now())
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	result, err := h.management.Dashboard(ctx, actor(c), brand, period)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}
