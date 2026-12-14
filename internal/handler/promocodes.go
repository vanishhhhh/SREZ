package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"srez/internal/entities"
	"srez/internal/usecase"
)

const promocodePath = "/workspace/brands/:id/promocodes"

func (h *Handler) promocodeRoutes(x *authHTTP) {
	add := func(method, path string, fn gin.HandlerFunc) {
		h.router.Handle(method, promocodePath+path, func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
			defer cancel()
			c.Request = c.Request.WithContext(ctx)
			c.Next()
		}, x.bearer, h.managementReady, fn)
	}
	add(http.MethodPost, "", h.createPromocode)
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		add(method, "/creation-operation", h.campaignOperation)
	}
	add(http.MethodGet, "", h.listPromocodes)
	add(http.MethodGet, "/:promo_id/stats", h.promoStats)
	add(http.MethodGet, "/:promo_id", h.getPromocode)
	add(http.MethodPatch, "/:promo_id", h.editPromocode)
	add(http.MethodPut, "/:promo_id/activation", h.setPromocodeActivation)
}

type promoTermsRequest struct {
	Kind               string    `json:"kind"`
	BasisPoints        *int64    `json:"basis_points"`
	FixedKopecks       *string   `json:"fixed_kopecks"`
	Scope              string    `json:"scope"`
	ProductIDs         []int64   `json:"product_ids"`
	StartsAt           time.Time `json:"starts_at"`
	EndsAt             time.Time `json:"ends_at"`
	TotalLimit         *int64    `json:"total_limit"`
	BuyerLimit         *int64    `json:"buyer_limit"`
	MinEligibleKopecks *string   `json:"min_eligible_kopecks"`
	FirstPurchaseOnly  bool      `json:"first_purchase_only"`
}

var promoMoneyPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,18})$`)
var promoETagPattern = regexp.MustCompile(`^"[a-f0-9]{64}"$`)

func promoMoney(value string) (int64, error) {
	if !promoMoneyPattern.MatchString(value) {
		return 0, entities.ErrInvalidValue
	}
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil {
		return 0, entities.ErrInvalidValue
	}
	return n, nil
}

func (r promoTermsRequest) terms() (entities.PromoTerms, error) {
	t := entities.PromoTerms{
		Kind: r.Kind, Scope: r.Scope, ProductIDs: r.ProductIDs, StartsAt: r.StartsAt, EndsAt: r.EndsAt,
		TotalLimit: r.TotalLimit, BuyerLimit: r.BuyerLimit, FirstPurchaseOnly: r.FirstPurchaseOnly,
	}
	var err error
	switch {
	case r.Kind == entities.PromoPercent && r.BasisPoints != nil && r.FixedKopecks == nil:
		t.Value = *r.BasisPoints
	case r.Kind == entities.PromoFixed && r.BasisPoints == nil && r.FixedKopecks != nil:
		t.Value, err = promoMoney(*r.FixedKopecks)
		if err != nil {
			return t, err
		}
	default:
		return t, entities.ErrInvalidValue
	}
	if r.MinEligibleKopecks != nil {
		t.MinEligibleKopecks, err = promoMoney(*r.MinEligibleKopecks)
	}
	return t, err
}

type promoTermsResponse struct {
	Kind               string    `json:"kind"`
	BasisPoints        *int64    `json:"basis_points,omitempty"`
	FixedKopecks       string    `json:"fixed_kopecks,omitempty"`
	Scope              string    `json:"scope"`
	ProductIDs         []int64   `json:"product_ids"`
	StartsAt           time.Time `json:"starts_at"`
	EndsAt             time.Time `json:"ends_at"`
	TotalLimit         *int64    `json:"total_limit"`
	BuyerLimit         *int64    `json:"buyer_limit"`
	MinEligibleKopecks string    `json:"min_eligible_kopecks"`
	FirstPurchaseOnly  bool      `json:"first_purchase_only"`
}

type promoResponse struct {
	ID            int64                `json:"id"`
	BrandID       int64                `json:"brand_id"`
	Code          string               `json:"code"`
	Name          string               `json:"name"`
	Terms         promoTermsResponse   `json:"terms"`
	Enabled       bool                 `json:"enabled"`
	Status        string               `json:"status"`
	BrandStatus   entities.BrandStatus `json:"brand_status"`
	Revision      int64                `json:"revision"`
	CreatedAt     time.Time            `json:"created_at"`
	UpdatedAt     time.Time            `json:"updated_at"`
	TermsLockedAt *time.Time           `json:"terms_locked_at"`
}

func promoDTO(view usecase.PromoView) promoResponse {
	p := view.Campaign
	t := p.Terms
	terms := promoTermsResponse{
		Kind: t.Kind, Scope: t.Scope, ProductIDs: append([]int64{}, t.ProductIDs...), StartsAt: t.StartsAt, EndsAt: t.EndsAt,
		TotalLimit: t.TotalLimit, BuyerLimit: t.BuyerLimit, MinEligibleKopecks: strconv.FormatInt(t.MinEligibleKopecks, 10),
		FirstPurchaseOnly: t.FirstPurchaseOnly,
	}
	if t.Kind == entities.PromoPercent {
		terms.BasisPoints = &t.Value
	} else {
		terms.FixedKopecks = strconv.FormatInt(t.Value, 10)
	}
	return promoResponse{
		ID: p.ID, BrandID: p.BrandID, Code: p.Code, Name: p.Name, Terms: terms, Enabled: p.Enabled,
		Status: view.Status, BrandStatus: view.BrandStatus, Revision: p.Revision,
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt, TermsLockedAt: p.TermsLockedAt,
	}
}

func promoHTTPError(c *gin.Context, err error) {
	var rate *usecase.PromoCreateRate
	switch {
	case errors.As(err, &rate):
		c.Header("Retry-After", strconv.FormatInt(rate.RetryAfter, 10))
		c.JSON(http.StatusTooManyRequests, errorResponse{"promocode creation rate limited"})
	case errors.Is(err, usecase.ErrPromoVersion):
		c.JSON(http.StatusPreconditionFailed, errorResponse{"promocode version changed"})
	case errors.Is(err, usecase.ErrPromoCodeUnavailable):
		c.JSON(http.StatusConflict, errorResponse{"code unavailable"})
	case errors.Is(err, usecase.ErrPromoKeyConflict):
		c.JSON(http.StatusConflict, errorResponse{"idempotency key conflict"})
	case errors.Is(err, usecase.ErrPromoCampaignCap):
		c.JSON(http.StatusConflict, errorResponse{"promocode campaign limit reached"})
	default:
		managementHTTPError(c, err)
	}
}

func readPromoBody(c *gin.Context, target any) bool {
	body, ok := readBoundedJSONBody(c, 8*1024)
	if !ok {
		return false
	}
	if !utf8.Valid(body) || !bytes.HasPrefix(bytes.TrimSpace(body), []byte("{")) ||
		checkCanonicalJSON(body, target) != nil || json.Unmarshal(body, target) != nil ||
		!validPromoNulls(body, false) {
		c.JSON(http.StatusBadRequest, errorResponse{"invalid promocode data"})
		return false
	}
	return true
}

func validPromoNulls(body []byte, terms bool) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(body, &fields) != nil {
		return false
	}
	for key, value := range fields {
		if bytes.Equal(value, []byte("null")) && !(terms && (key == "total_limit" || key == "buyer_limit")) {
			return false
		}
		if key == "terms" && !validPromoNulls(value, true) {
			return false
		}
	}
	return true
}

func promoResource(c *gin.Context) (brand, id int64, ok bool) {
	brand, ok = resourceID(c)
	if !ok {
		return
	}
	id, err := positiveOrderParam(c.Param("promo_id"))
	if err != nil {
		promoHTTPError(c, err)
	}
	return brand, id, err == nil
}

func promoIfMatch(c *gin.Context) (string, bool) {
	values := c.Request.Header.Values("If-Match")
	if len(values) == 1 && promoETagPattern.MatchString(values[0]) {
		return values[0], true
	}
	if len(values) == 0 {
		c.JSON(http.StatusPreconditionRequired, errorResponse{"If-Match required"})
	} else {
		c.JSON(http.StatusBadRequest, errorResponse{"invalid If-Match"})
	}
	return "", false
}

func writePromo(c *gin.Context, status int, view usecase.PromoView, err error) {
	if err != nil {
		promoHTTPError(c, err)
		return
	}
	c.Header("ETag", view.ETag())
	c.JSON(status, promoDTO(view))
}

func (h *Handler) createPromocode(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	keys := c.Request.Header.Values("Idempotency-Key")
	if len(keys) != 1 {
		c.JSON(http.StatusBadRequest, errorResponse{"one Idempotency-Key required"})
		return
	}
	var input struct {
		Code  string            `json:"code"`
		Name  string            `json:"name"`
		Terms promoTermsRequest `json:"terms"`
	}
	if !readPromoBody(c, &input) {
		return
	}
	terms, err := input.Terms.terms()
	if err != nil {
		promoHTTPError(c, err)
		return
	}
	result, err := h.management.CreatePromocode(c.Request.Context(), actor(c), brand, keys[0],
		usecase.PromoCreate{Code: input.Code, Name: input.Name, Terms: terms})
	if err == nil {
		c.Header("Location", fmt.Sprintf("/workspace/brands/%d/promocodes/%d", brand, result.Campaign.ID))
	}
	writePromo(c, http.StatusCreated, result, err)
}

func parsePromoQuery(raw string) (usecase.PromoQuery, error) {
	query := usecase.PromoQuery{Limit: 20}
	if len(raw) > 1024 {
		return query, entities.ErrInvalidValue
	}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return query, entities.ErrInvalidValue
	}
	for key, list := range values {
		if len(list) != 1 || !utf8.ValidString(list[0]) {
			return query, entities.ErrInvalidValue
		}
		value := list[0]
		switch key {
		case "limit":
			limit, err := positiveOrderParam(value)
			if err != nil || limit > 50 {
				return query, entities.ErrInvalidValue
			}
			query.Limit = int(limit)
		case "cursor":
			query.BeforeID, err = positiveOrderParam(value)
			if err != nil {
				return query, err
			}
		case "q":
			query.Search = value
		case "scope":
			query.Scope = value
		case "status":
			query.Status = value
		default:
			return query, entities.ErrInvalidValue
		}
	}
	return query, nil
}

func (h *Handler) listPromocodes(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	query, err := parsePromoQuery(c.Request.URL.RawQuery)
	if err != nil {
		promoHTTPError(c, err)
		return
	}
	items, next, err := h.management.Promocodes(c.Request.Context(), actor(c), brand, query)
	if err != nil {
		promoHTTPError(c, err)
		return
	}
	result := make([]promoResponse, 0, len(items))
	for _, item := range items {
		result = append(result, promoDTO(item))
	}
	c.JSON(http.StatusOK, gin.H{"items": result, "next_cursor": next})
}

func (h *Handler) getPromocode(c *gin.Context) {
	brand, id, ok := promoResource(c)
	if ok {
		view, err := h.management.Promocode(c.Request.Context(), actor(c), brand, id)
		writePromo(c, http.StatusOK, view, err)
	}
}

func (h *Handler) editPromocode(c *gin.Context) {
	brand, id, ok := promoResource(c)
	if !ok {
		return
	}
	match, ok := promoIfMatch(c)
	if !ok {
		return
	}
	var input struct {
		Name  *string            `json:"name"`
		Terms *promoTermsRequest `json:"terms"`
	}
	if !readPromoBody(c, &input) {
		return
	}
	patch := usecase.PromoPatch{Name: input.Name}
	if input.Terms != nil {
		terms, err := input.Terms.terms()
		if err != nil {
			promoHTTPError(c, err)
			return
		}
		patch.Terms = &terms
	}
	view, err := h.management.EditPromocode(c.Request.Context(), actor(c), brand, id, match, patch)
	writePromo(c, http.StatusOK, view, err)
}

func (h *Handler) setPromocodeActivation(c *gin.Context) {
	brand, id, ok := promoResource(c)
	if !ok {
		return
	}
	match, ok := promoIfMatch(c)
	if !ok {
		return
	}
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if !readPromoBody(c, &input) {
		return
	}
	if input.Enabled == nil {
		promoHTTPError(c, entities.ErrInvalidValue)
		return
	}
	view, err := h.management.SetPromocodeActivation(c.Request.Context(), actor(c), brand, id, match, *input.Enabled)
	writePromo(c, http.StatusOK, view, err)
}

func (h *Handler) promoStats(c *gin.Context) {
	brand, id, ok := promoResource(c)
	if !ok {
		return
	}
	period, err := usecase.ParseDashboardRange(c.Query("from"), c.Query("until"), time.Now())
	if err != nil {
		promoHTTPError(c, err)
		return
	}
	stats, err := h.management.PromoStats(c.Request.Context(), actor(c), brand, id, period)
	if err != nil {
		promoHTTPError(c, err)
		return
	}
	c.JSON(200, gin.H{"demo": stats, "commercial": nil, "from": period.From, "until": period.Until})
}
