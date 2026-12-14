package handler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"srez/internal/entities"
	"srez/internal/fileimport"
	"srez/internal/usecase"
)

type fileImportStore interface {
	FileAccess(context.Context, usecase.ImportScope, bool) error
	FilePreview(context.Context, usecase.ImportScope, usecase.ImportSource) (usecase.FileImportPreview, error)
	FileReport(context.Context, usecase.ImportScope, []int64) (usecase.ImportJob, error)
	Session(context.Context, usecase.ImportScope, int64) (usecase.ImportSession, error)
	Select(context.Context, usecase.ImportScope, int64, string, []usecase.ImportChoice) (usecase.ImportSession, error)
	Confirm(context.Context, usecase.ImportScope, int64, string) (usecase.ImportSession, error)
}

func (h *Handler) SetFileImports(store fileImportStore) {
	h.fileImports = store
	h.fileImportSlots = make(chan struct{}, 2)
}

func (h *Handler) fileImportRoutes(auth *authHTTP) {
	if h.fileImports == nil {
		return
	}
	group := h.router.Group("/workspace/brands/:id/file-imports", auth.bearer, func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Header("X-Content-Type-Options", "nosniff")
	})
	group.GET("", h.fileImportStart)
	group.GET("/templates/:format", h.fileImportStart)
	group.POST("/structure/:format", h.fileImportRead)
	group.POST("/previews/:format", h.fileImportRead)
	group.GET("/report", h.fileImportReport)
	group.GET("/sessions/:import_id", h.fileImportSession)
	group.PUT("/sessions/:import_id/selection", h.fileImportSession)
	group.POST("/sessions/:import_id/confirm", h.fileImportSession)
	group.GET("/sessions/:import_id/report", h.fileImportSession)
}

func fileImportScope(c *gin.Context) (usecase.ImportScope, bool) {
	brand, ok := resourceID(c)
	return usecase.ImportScope{Brand: brand, Actor: actor(c), File: true}, ok
}

func fileImportError(c *gin.Context, err error) {
	status, code := 0, ""
	switch {
	case errors.Is(err, fileimport.ErrFormat):
		status, code = http.StatusUnprocessableEntity, "file_import_format"
	case errors.Is(err, fileimport.ErrLimit):
		status, code = http.StatusRequestEntityTooLarge, "file_import_limit"
	case errors.Is(err, fileimport.ErrOptions), errors.Is(err, entities.ErrInvalidValue):
		status, code = http.StatusBadRequest, "file_import_options"
	case errors.Is(err, context.DeadlineExceeded):
		status, code = http.StatusRequestTimeout, "file_import_timeout"
	}
	if status != 0 {
		c.JSON(status, errorResponse{code})
		return
	}
	crmHTTPError(c, err)
}

func (h *Handler) fileImportStart(c *gin.Context) {
	scope, ok := fileImportScope(c)
	if !ok {
		return
	}
	if err := h.fileImports.FileAccess(c.Request.Context(), scope, false); err != nil {
		fileImportError(c, err)
		return
	}
	if format := c.Param("format"); format != "" {
		data, mime, err := fileimport.Template(format)
		if err != nil {
			fileImportError(c, err)
			return
		}
		c.Header("Content-Disposition", `attachment; filename="srez-products.`+format+`"`)
		c.Data(http.StatusOK, mime, data)
		return
	}
	c.JSON(http.StatusOK, gin.H{"max_bytes": fileimport.MaxFileBytes, "max_rows": fileimport.MaxRows,
		"max_columns": fileimport.MaxColumns, "max_products": fileimport.MaxProducts, "max_sheets": fileimport.MaxSheets})
}

func decodeImportData(data []byte, target any) bool {
	data = bytes.TrimSpace(data)
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	return len(data) > 0 && data[0] == '{' && decoder.Decode(target) == nil && decoder.Decode(new(any)) == io.EOF
}

func (h *Handler) fileImportRead(c *gin.Context) {
	scope, ok := fileImportScope(c)
	if !ok {
		return
	}
	format := c.Param("format")
	if format != "csv" && format != "xlsx" {
		fileImportError(c, fileimport.ErrFormat)
		return
	}
	var options fileimport.Options
	header := c.GetHeader("X-Import-Options")
	if len(header) > 2048 || !decodeImportData([]byte(header), &options) {
		fileImportError(c, fileimport.ErrOptions)
		return
	}
	if options.Header < 0 || options.Header > 1048576 ||
		(format == "xlsx" && (options.Encoding != "" || options.Delimiter != "")) {
		fileImportError(c, fileimport.ErrOptions)
		return
	}
	ctx := c.Request.Context()
	if err := h.fileImports.FileAccess(ctx, scope, true); err != nil {
		fileImportError(c, err)
		return
	}
	select {
	case h.fileImportSlots <- struct{}{}:
		defer func() { <-h.fileImportSlots }()
	default:
		fileImportError(c, usecase.ErrCRMRateLimited)
		return
	}
	if c.Request.ContentLength > fileimport.MaxFileBytes {
		fileImportError(c, fileimport.ErrLimit)
		return
	}
	body := http.MaxBytesReader(c.Writer, c.Request.Body, fileimport.MaxFileBytes)
	defer body.Close()
	data, err := io.ReadAll(body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			fileImportError(c, fileimport.ErrLimit)
		} else {
			fileImportError(c, fileimport.ErrFormat)
		}
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	doc, err := fileimport.Read(ctx, data, format, options)
	if err != nil {
		fileImportError(c, err)
		return
	}
	if strings.Contains(c.FullPath(), "/structure/") {
		c.JSON(http.StatusOK, doc.Structure(options.Header))
		return
	}
	digest := sha256.Sum256(data)
	source, err := fileimport.NewSource(ctx, doc, format, hex.EncodeToString(digest[:]), options)
	if err != nil {
		fileImportError(c, err)
		return
	}
	out, err := h.fileImports.FilePreview(ctx, scope, source)
	if err != nil {
		fileImportError(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

type importSelectionRequest struct {
	Revision string `json:"revision"`
	Items    []struct {
		Item     *int                     `json:"item"`
		Price    *int64                   `json:"price,omitempty,string"`
		Category entities.ProductCategory `json:"category"`
	} `json:"items"`
}

func (r importSelectionRequest) choices() ([]usecase.ImportChoice, error) {
	choices := make([]usecase.ImportChoice, len(r.Items))
	for i, item := range r.Items {
		if item.Item == nil {
			return nil, entities.ErrInvalidValue
		}
		choices[i] = usecase.ImportChoice{Item: *item.Item, Price: item.Price, Category: item.Category}
	}
	return choices, nil
}

func decodeFileImportRequest(c *gin.Context, target any) bool {
	body, ok := readBoundedJSONBody(c, 4*1024)
	if !ok {
		return false
	}
	if !decodeImportData(body, target) {
		fileImportError(c, fileimport.ErrOptions)
		return false
	}
	return true
}

func (h *Handler) fileImportSession(c *gin.Context) {
	scope, ok := fileImportScope(c)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(c.Param("import_id"), 10, 64)
	if err != nil || id <= 0 {
		fileImportError(c, fileimport.ErrOptions)
		return
	}
	ctx := c.Request.Context()
	status := http.StatusOK
	var out usecase.ImportSession
	switch c.Request.Method {
	case http.MethodGet:
		out, err = h.fileImports.Session(ctx, scope, id)
	case http.MethodPut:
		var request importSelectionRequest
		if !decodeFileImportRequest(c, &request) {
			return
		}
		if !usecase.ValidImportRevision(request.Revision) {
			fileImportError(c, fileimport.ErrOptions)
			return
		}
		var choices []usecase.ImportChoice
		if choices, err = request.choices(); err == nil {
			out, err = h.fileImports.Select(ctx, scope, id, request.Revision, choices)
		}
	case http.MethodPost:
		var request struct {
			Revision string `json:"revision"`
		}
		if !decodeFileImportRequest(c, &request) {
			return
		}
		if !usecase.ValidImportRevision(request.Revision) {
			fileImportError(c, fileimport.ErrOptions)
			return
		}
		out, err = h.fileImports.Confirm(ctx, scope, id, request.Revision)
		status = http.StatusAccepted
	}
	if err != nil {
		fileImportError(c, err)
		return
	}
	if strings.HasSuffix(c.FullPath(), "/report") {
		if out.Job == nil || (out.Job.State != "completed" && out.Job.State != "cancelled") {
			fileImportError(c, usecase.ErrConflict)
			return
		}
		sendFileReport(c, *out.Job)
		return
	}
	c.JSON(status, out)
}

func (h *Handler) fileImportReport(c *gin.Context) {
	scope, ok := fileImportScope(c)
	if !ok {
		return
	}
	query := c.Query("batches")
	if len(query) > 512 {
		fileImportError(c, fileimport.ErrOptions)
		return
	}
	fields := strings.Split(query, ",")
	maxBatches := (fileimport.MaxProducts + usecase.ImportBatchSize - 1) / usecase.ImportBatchSize
	if len(fields) > maxBatches {
		fileImportError(c, fileimport.ErrOptions)
		return
	}
	ids := make([]int64, 0, len(fields))
	seen := map[int64]bool{}
	for _, field := range fields {
		id, err := strconv.ParseInt(field, 10, 64)
		if err != nil || id <= 0 || seen[id] {
			fileImportError(c, fileimport.ErrOptions)
			return
		}
		seen[id] = true
		ids = append(ids, id)
	}
	report, err := h.fileImports.FileReport(c.Request.Context(), scope, ids)
	if err != nil {
		fileImportError(c, err)
		return
	}
	sendFileReport(c, report)
}

func sendFileReport(c *gin.Context, report usecase.ImportJob) {
	data, err := fileimport.Report(report)
	if err != nil {
		fileImportError(c, err)
		return
	}
	c.Header("Content-Disposition", `attachment; filename="srez-import-report.csv"`)
	c.Data(http.StatusOK, fileimport.CSVType, data)
}
