package handler

import (
	"errors"
	"github.com/gin-gonic/gin"
	"net/url"
	"srez/internal/usecase"
	"strconv"
)

func (h *Handler) SetFollowing(repo usecase.Following) { h.following = repo }
func (h *Handler) followRoutes(x *authHTTP) {
	if h.following == nil {
		return
	}
	h.router.GET("/brand-directory", h.directory)
	h.router.GET("/brand-directory/:id", h.directory)
	h.router.GET("/me/follows", x.bearer, h.directory)
	h.router.GET("/me/follows/:id", x.bearer, h.directory)
	h.router.PUT("/me/follows/:id", x.bearer, h.setFollow)
	h.router.DELETE("/me/follows/:id", x.bearer, h.setFollow)
	h.router.GET("/me/following-products", x.bearer, func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		h.productPage(c, usecase.ProductQuery{FollowingUserID: actor(c), Page: 1, Limit: 8, Sort: "newest"})
	})
}

func (h *Handler) directory(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	var user, id int64
	if _, ok := c.Get("auth_user_id"); ok {
		user = actor(c)
	}
	params, err := url.ParseQuery(c.Request.URL.RawQuery)
	if err != nil || len(params["q"]) > 1 || len(params["page"]) > 1 {
		c.AbortWithStatus(400)
		return
	}
	page := int64(1)
	if params.Has("page") {
		page, err = strconv.ParseInt(params.Get("page"), 10, 32)
	}
	if err != nil || page < 1 || page > 1000 {
		c.AbortWithStatus(400)
		return
	}
	if c.Param("id") != "" {
		id, err = strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id < 1 || page != 1 {
			c.AbortWithStatus(400)
			return
		}
	}
	var search string
	if id == 0 {
		var ok bool
		search, ok = usecase.NormalizeBrandSearch(params.Get("q"))
		if !ok {
			c.AbortWithStatus(400)
			return
		}
	}
	if search != "" {
		if !h.acquireSearchSlot(c) {
			return
		}
		defer h.releaseSearchSlot()
	}
	items, total, mine, err := h.following.Directory(c.Request.Context(), user, id, (page-1)*24, user != 0 && params.Get("view") == "following" && id == 0, search)
	if err != nil {
		c.AbortWithStatus(500)
		return
	}
	if id != 0 && len(items) == 0 {
		c.AbortWithStatus(404)
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, item := range items {
		row := gin.H{"brand": brandDTO(item.Brand), "followers": item.Followers}
		if user != 0 {
			row["following"] = item.Following
		}
		out = append(out, row)
	}
	c.JSON(200, gin.H{"items": out, "total": total, "subscriptions": mine})
}

func (h *Handler) setFollow(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id < 1 {
		c.AbortWithStatus(400)
		return
	}
	err = h.following.SetFollow(c.Request.Context(), actor(c), id, c.Request.Method == "PUT", visitDigest(c, id))
	if errors.Is(err, usecase.ErrBrandNotFound) {
		c.AbortWithStatus(404)
		return
	}
	if err != nil {
		c.AbortWithStatus(500)
		return
	}
	c.Status(204)
}
