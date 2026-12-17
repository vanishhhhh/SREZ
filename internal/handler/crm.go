package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"srez/internal/entities"
	"srez/internal/integration"
	"srez/internal/usecase"
)

func (h *Handler) SetCRM(crm *usecase.CRM) { h.crm = crm }

func (h *Handler) crmRoutes(auth *authHTTP) {
	if h.crm == nil {
		return
	}
	crm := h.router.Group("/workspace/brands/:id/crm", auth.bearer, func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
	})
	crm.POST("/discovery", h.crmDiscover)
	connections := crm.Group("/connections")
	connections.POST("", h.createCRMConnection)
	connections.GET("", h.listCRMConnections)
	connections.GET("/:connection_id", h.crmConnection)
	connections.PUT("/:connection_id/settings", h.crmConnection)
	connections.POST("/:connection_id/check", h.crmConnection)
	connections.POST("/:connection_id/resume", h.crmConnection)
	connections.PUT("/:connection_id/credentials", h.crmConnection)
	connections.DELETE("/:connection_id/credentials", h.crmConnection)
	connections.POST("/:connection_id/disable", h.crmConnection)
	connections.GET("/:connection_id/options", h.crmDiscover)
	connections.POST("/:connection_id/jobs", h.crmJobs)
	connections.GET("/:connection_id/jobs", h.crmJobs)
	connections.GET("/:connection_id/jobs/:job_id", h.crmJob)
	connections.POST("/:connection_id/jobs/:job_id/cancel", h.crmJob)
	connections.GET("/:connection_id/snapshots", h.crmSnapshots)
	connections.GET("/:connection_id/snapshots/latest", h.crmSnapshots)
	connections.GET("/:connection_id/snapshots/:snapshot_id/assortment", h.crmAssortment)
	connections.POST("/:connection_id/snapshots/:snapshot_id/imports", h.crmImports)
	connections.GET("/:connection_id/snapshots/:snapshot_id/imports/:import_id", h.crmImports)
	connections.PUT("/:connection_id/snapshots/:snapshot_id/imports/:import_id/selection", h.crmImports)
	connections.POST("/:connection_id/snapshots/:snapshot_id/imports/:import_id/confirm", h.crmImports)
}

func decodeCRM(c *gin.Context, target any) bool {
	body, ok := readBoundedJSONBody(c, 4*1024)
	if !ok {
		return false
	}
	data := bytes.TrimSpace(body)
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if len(data) == 0 || data[0] != '{' || decoder.Decode(target) != nil || decoder.Decode(new(any)) != io.EOF {
		c.JSON(http.StatusBadRequest, errorResponse{"invalid CRM request"})
		return false
	}
	return true
}

func crmHTTPError(c *gin.Context, err error) {
	status, code := http.StatusInternalServerError, "crm_operation_failed"
	var provider *integration.Error
	switch {
	case errors.Is(err, usecase.ErrResourceHidden):
		status, code = http.StatusNotFound, "resource_not_found"
	case errors.Is(err, usecase.ErrForbidden):
		status, code = http.StatusForbidden, "operation_forbidden"
	case errors.Is(err, usecase.ErrConflict):
		status, code = http.StatusConflict, "state_conflict"
	case errors.Is(err, usecase.ErrCRMWorkerDisabled):
		status, code = http.StatusServiceUnavailable, "worker_disabled"
	case errors.Is(err, entities.ErrInvalidValue):
		status, code = http.StatusBadRequest, "invalid_crm_request"
	case errors.Is(err, integration.ErrCredentialUnavailable):
		status, code = http.StatusServiceUnavailable, "credential_unavailable"
	case errors.Is(err, usecase.ErrCRMRateLimited):
		c.Header("Retry-After", "20")
		status, code = http.StatusTooManyRequests, "rate_limited"
	case errors.As(err, &provider):
		switch provider.Code {
		case integration.InvalidConfig, integration.InvalidCredentials, integration.PermissionDenied,
			integration.AccountMismatch, integration.UnsupportedCurrency, integration.ResourceNotFound:
			status, code = http.StatusUnprocessableEntity, string(provider.Code)
		case integration.RateLimited, integration.ProviderUnavailable, integration.RequestTimeout,
			integration.InvalidResponse, integration.ResourceLimitExceeded, integration.RequestRejected,
			integration.PaginationInconsistency:
			status, code = http.StatusBadGateway, string(provider.Code)
		default:
			status, code = http.StatusBadGateway, "provider_unavailable"
		}
	}
	c.JSON(status, errorResponse{code})
}

func (h *Handler) createCRMConnection(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	var request struct {
		Provider integration.ProviderID `json:"provider"`
		Settings usecase.CRMSettings    `json:"settings"`
		Token    string                 `json:"token"`
	}
	if !decodeCRM(c, &request) {
		return
	}
	result, err := h.crm.Create(c.Request.Context(), actor(c), brand, request.Provider, request.Settings, integration.Secret(request.Token))
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(http.StatusCreated, result)
}

func (h *Handler) listCRMConnections(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	var after int64
	if value := c.Query("after"); value != "" {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			crmHTTPError(c, entities.ErrInvalidValue)
			return
		}
		after = id
	}
	result, err := h.crm.List(c.Request.Context(), actor(c), brand, after)
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"bitrix24_simulator": h.crm.PortalEnabled(brand), "connections": result, "worker_enabled": h.crm.WorkerEnabled()})
}

func (h *Handler) crmConnection(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(c.Param("connection_id"), 10, 64)
	if err != nil || id <= 0 {
		crmHTTPError(c, entities.ErrInvalidValue)
		return
	}
	ctx, uid := c.Request.Context(), actor(c)
	var result usecase.CRMConnection
	switch c.Request.Method + " " + c.FullPath() {
	case "PUT /workspace/brands/:id/crm/connections/:connection_id/settings":
		var settings usecase.CRMSettings
		if !decodeCRM(c, &settings) {
			return
		}
		result, err = h.crm.SetSettings(ctx, uid, brand, id, settings)
	case "PUT /workspace/brands/:id/crm/connections/:connection_id/credentials":
		var request struct {
			Token string `json:"token"`
		}
		if !decodeCRM(c, &request) {
			return
		}
		result, err = h.crm.ReplaceCredentials(ctx, uid, brand, id, integration.Secret(request.Token))
	case "POST /workspace/brands/:id/crm/connections/:connection_id/resume":
		if !crmBodyless(c) {
			return
		}
		result, err = h.crm.Resume(ctx, uid, brand, id)
	case "POST /workspace/brands/:id/crm/connections/:connection_id/check":
		if !crmBodyless(c) {
			return
		}
		result, err = h.crm.Check(ctx, uid, brand, id)
	case "POST /workspace/brands/:id/crm/connections/:connection_id/disable",
		"DELETE /workspace/brands/:id/crm/connections/:connection_id/credentials":
		if !crmBodyless(c) {
			return
		}
		result, err = h.crm.Disconnect(ctx, uid, brand, id, c.Request.Method == http.MethodDelete)
	default:
		result, err = h.crm.Get(ctx, uid, brand, id)
	}
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

func crmBodyless(c *gin.Context) bool {
	body, ok := readBoundedJSONBody(c, 4*1024)
	if ok && len(bytes.TrimSpace(body)) != 0 {
		crmHTTPError(c, entities.ErrInvalidValue)
		return false
	}
	return ok
}
