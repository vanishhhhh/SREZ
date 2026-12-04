package handler

import (
	"errors"
	"github.com/gin-gonic/gin"
	"srez/internal/usecase"
	"strconv"
)

func (h *Handler) SetReviews(r *usecase.Reviews) { h.reviews = r }
func (h *Handler) reviewsReady(c *gin.Context) {
	if h.reviews == nil {
		c.AbortWithStatusJSON(503, errorResponse{"reviews unavailable"})
		return
	}
	c.Next()
}
func (h *Handler) reviewRoutes(x *authHTTP) {
	h.router.GET("/products/:id/reviews/me", x.bearer, h.reviewsReady, h.myReview)
	h.router.POST("/products/:id/reviews", x.bearer, h.reviewsReady, h.createReview)
	h.router.PUT("/products/:id/reviews/me", x.bearer, h.reviewsReady, h.updateReview)
	h.router.DELETE("/products/:id/reviews/me", x.bearer, h.reviewsReady, h.deleteReview)
}
func reviewID(c *gin.Context) (int64, bool) {
	id, e := strconv.ParseInt(c.Param("id"), 10, 64)
	if e != nil || id < 1 {
		c.JSON(400, errorResponse{"invalid product ID"})
		return 0, false
	}
	return id, true
}
func reviewError(c *gin.Context, e error) {
	status, msg := 500, "review operation failed"
	switch {
	case errors.Is(e, usecase.ErrReviewInvalid):
		status, msg = 400, "invalid review data"
	case errors.Is(e, usecase.ErrReviewNotFound):
		status, msg = 404, "resource not found"
	case errors.Is(e, usecase.ErrReviewForbidden):
		status, msg = 403, "confirmed purchase required"
	case errors.Is(e, usecase.ErrReviewExists):
		status, msg = 409, "review already exists"
	case errors.Is(e, usecase.ErrReviewRate):
		status, msg = 429, "try later"
		c.Header("Retry-After", "60")
	}
	c.JSON(status, errorResponse{msg})
}
func (h *Handler) listReviews(c *gin.Context) {
	id, ok := reviewID(c)
	if !ok {
		return
	}
	sort, page, limit := "newest", 1, 20
	for key, values := range c.Request.URL.Query() {
		if len(values) != 1 || values[0] == "" {
			reviewError(c, usecase.ErrReviewInvalid)
			return
		}
		var e error
		switch key {
		case "sort":
			sort = values[0]
		case "page":
			page, e = strconv.Atoi(values[0])
		case "limit":
			limit, e = strconv.Atoi(values[0])
		default:
			e = usecase.ErrReviewInvalid
		}
		if e != nil {
			reviewError(c, usecase.ErrReviewInvalid)
			return
		}
	}
	out, e := h.reviews.List(c.Request.Context(), id, sort, page, limit)
	if e != nil {
		reviewError(c, e)
		return
	}
	c.JSON(200, out)
}
func (h *Handler) myReview(c *gin.Context) {
	id, ok := reviewID(c)
	if !ok {
		return
	}
	r, can, e := h.reviews.Mine(c.Request.Context(), id, actor(c))
	if e != nil {
		reviewError(c, e)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(200, gin.H{"review": r, "can_review": can})
}
func (h *Handler) writeReview(c *gin.Context, method string) {
	id, ok := reviewID(c)
	if !ok {
		return
	}
	var r struct {
		Rating int    `json:"rating"`
		Text   string `json:"text"`
	}
	if method == "delete" {
		if !withoutRequestBody(c) {
			return
		}
	} else if !decodeUserRequest(c, &r) {
		return
	}
	out, e := h.reviews.Write(c.Request.Context(), id, actor(c), method, r.Rating, r.Text)
	if e != nil {
		reviewError(c, e)
		return
	}
	if method == "delete" {
		c.Status(204)
		return
	}
	if method == "create" {
		c.JSON(201, out)
		return
	}
	c.JSON(200, out)
}
func (h *Handler) createReview(c *gin.Context) { h.writeReview(c, "create") }
func (h *Handler) updateReview(c *gin.Context) { h.writeReview(c, "update") }
func (h *Handler) deleteReview(c *gin.Context) { h.writeReview(c, "delete") }
