package handler

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"srez/internal/entities"
	"srez/internal/integration"
	"srez/internal/usecase"
)

func crmOptionalInt(c *gin.Context, key string, min, max int64) (int64, bool) {
	raw := c.Query(key)
	if raw == "" {
		return 0, true
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < min || id > max {
		crmHTTPError(c, entities.ErrInvalidValue)
		return 0, false
	}
	return id, true
}

func crmRouteID(c *gin.Context, key string) (int64, bool) {
	id, err := strconv.ParseInt(c.Param(key), 10, 64)
	if err != nil || id < 1 {
		crmHTTPError(c, entities.ErrInvalidValue)
		return 0, false
	}
	return id, true
}

func (h *Handler) crmDiscover(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	var connection int64
	var request struct {
		Provider integration.ProviderID `json:"provider"`
		Token    string                 `json:"token"`
	}
	if c.Request.Method == http.MethodGet {
		connection, ok = crmRouteID(c, "connection_id")
		if !ok {
			return
		}
	} else if !decodeCRM(c, &request) {
		return
	}
	options, err := h.crm.Discovery(c.Request.Context(), actor(c), brand, connection, request.Provider, integration.BearerToken(request.Token))
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, options)
}

func (h *Handler) crmJobs(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	connection, ok := crmRouteID(c, "connection_id")
	if !ok {
		return
	}
	ctx, uid := c.Request.Context(), actor(c)
	if c.Request.Method == http.MethodPost {
		if !crmBodyless(c) {
			return
		}
		job, err := h.crm.StartSync(ctx, uid, brand, connection, c.GetHeader("Idempotency-Key"))
		if err != nil {
			crmHTTPError(c, err)
			return
		}
		c.JSON(http.StatusAccepted, job)
		return
	}
	before, ok := crmOptionalInt(c, "before", 1, 1<<63-1)
	if !ok {
		return
	}
	jobs, err := h.crm.Jobs(ctx, uid, brand, connection, before)
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"jobs": jobs})
}

func (h *Handler) crmJob(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	connection, ok := crmRouteID(c, "connection_id")
	if !ok {
		return
	}
	job, ok := crmRouteID(c, "job_id")
	if !ok {
		return
	}
	cancel := c.Request.Method == http.MethodPost
	if cancel && !crmBodyless(c) {
		return
	}
	result, err := h.crm.Job(c.Request.Context(), actor(c), brand, connection, job, cancel)
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

func (h *Handler) crmSnapshots(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	connection, ok := crmRouteID(c, "connection_id")
	if !ok {
		return
	}
	latest := c.FullPath() == "/workspace/brands/:id/crm/connections/:connection_id/snapshots/latest"
	limit := usecase.CRMListSize
	var before int64
	if latest {
		limit = 1
	} else {
		before, ok = crmOptionalInt(c, "before", 1, 1<<63-1)
		if !ok {
			return
		}
	}
	snapshots, err := h.crm.Snapshots(c.Request.Context(), actor(c), brand, connection, before, limit)
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	if latest {
		var snapshot *usecase.CRMSnapshot
		if len(snapshots) == 1 {
			snapshot = &snapshots[0]
		}
		c.JSON(http.StatusOK, gin.H{"snapshot": snapshot})
		return
	}
	c.JSON(http.StatusOK, gin.H{"snapshots": snapshots})
}

func (h *Handler) crmAssortment(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	connection, ok := crmRouteID(c, "connection_id")
	if !ok {
		return
	}
	snapshot, ok := crmRouteID(c, "snapshot_id")
	if !ok {
		return
	}
	offset, ok := crmOptionalInt(c, "offset", 0, 50000)
	if !ok {
		return
	}
	page, err := h.crm.Assortment(c.Request.Context(), actor(c), brand, connection, snapshot, usecase.CRMSnapshotFilter{
		Query: c.Query("q"), Archive: c.Query("archive"), Offset: int(offset),
	})
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}
