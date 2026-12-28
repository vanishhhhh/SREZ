package handler

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"github.com/gin-gonic/gin"

	"srez/internal/usecase"
)

func (h *Handler) GetProducts(c *gin.Context) {
	values, err := url.ParseQuery(c.Request.URL.RawQuery)
	if err != nil {
		c.JSON(http.StatusBadRequest, errorResponse{Error: "некорректные параметры каталога"})
		return
	}
	query, err := parseProductQuery(values)
	if err != nil {
		c.JSON(http.StatusBadRequest, errorResponse{Error: "некорректные параметры каталога"})
		return
	}
	if query.Search != "" || query.Sort == "recommended" {
		if !h.acquireSearchSlot(c) {
			return
		}
		defer h.releaseSearchSlot()
	}
	h.productPage(c, query)
}
func (h *Handler) productPage(c *gin.Context, query usecase.ProductQuery) {
	page, err := h.products.Browse(c.Request.Context(), query)
	if errors.Is(err, usecase.ErrCatalogSearchUnavailable) {
		c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "поиск по каталогу временно недоступен"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, errorResponse{Error: "не удалось загрузить товары"})
		return
	}
	response := make([]productCardResponse, 0, len(page.Items))
	for _, product := range page.Items {
		response = append(response, productCardDTO(product))
	}
	totalPages := int64(0)
	if page.Total > 0 {
		totalPages = (page.Total-1)/int64(page.Limit) + 1
	}
	c.Header("X-Total-Count", strconv.FormatInt(page.Total, 10))
	c.Header("X-Page", strconv.FormatInt(page.Page, 10))
	c.Header("X-Limit", strconv.Itoa(page.Limit))
	c.Header("X-Total-Pages", strconv.FormatInt(totalPages, 10))
	if h.discovery != nil {
		c.Header("X-Discovery-Analytics", "true")
	}
	c.JSON(http.StatusOK, response)
}

func (h *Handler) GetProduct(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusBadRequest, errorResponse{Error: "id должен быть положительным целым числом int64"})
		return
	}
	detail, err := h.products.Get(c.Request.Context(), id)
	if errors.Is(err, usecase.ErrProductNotFound) {
		c.JSON(http.StatusNotFound, errorResponse{Error: "товар не найден"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, errorResponse{Error: "не удалось загрузить товар"})
		return
	}
	if h.discovery != nil {
		c.Header("X-Discovery-Analytics", "true")
	}
	c.JSON(http.StatusOK, productDetailDTO(detail.Product, detail.Publication))
}

// GetProductSuggestions uses the same public selection and ranking as the catalog.
func (h *Handler) GetProductSuggestions(c *gin.Context) {
	values, err := url.ParseQuery(c.Request.URL.RawQuery)
	if err != nil {
		c.JSON(http.StatusBadRequest, errorResponse{Error: "некорректные параметры каталога"})
		return
	}
	query, err := parseProductQuery(values)
	if err != nil || query.Search == "" {
		c.JSON(http.StatusBadRequest, errorResponse{Error: "некорректные параметры каталога"})
		return
	}
	if !h.acquireSearchSlot(c) {
		return
	}
	defer h.releaseSearchSlot()
	query.Page, query.Limit = 1, 8
	page, err := h.products.Browse(c.Request.Context(), query)
	if errors.Is(err, usecase.ErrCatalogSearchUnavailable) {
		c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "поиск по каталогу временно недоступен"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, errorResponse{Error: "не удалось загрузить товары"})
		return
	}
	type suggestion struct {
		ID        int64  `json:"id"`
		Name      string `json:"name"`
		BrandName string `json:"brand_name"`
	}
	result := make([]suggestion, 0, len(page.Items))
	for _, item := range page.Items {
		result = append(result, suggestion{ID: item.Product.ID(), Name: item.Product.Name(), BrandName: item.BrandName})
	}
	c.JSON(http.StatusOK, result)
}

// Search requests share a bounded budget so expensive catalog scans cannot
// consume the entire connection pool under a burst of concurrent requests.
func (h *Handler) acquireSearchSlot(c *gin.Context) bool {
	select {
	case h.searchSlots <- struct{}{}:
		return true
	default:
		c.Header("Retry-After", "1")
		c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "поиск по каталогу временно недоступен"})
		return false
	}
}

func (h *Handler) releaseSearchSlot() { <-h.searchSlots }
