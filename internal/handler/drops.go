package handler

import (
	"context"
	"net/url"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"srez/internal/entities"
	"srez/internal/usecase"
)

func (h *Handler) SetDrops(d *usecase.Drops) { h.drops = d }
func (h *Handler) dropRoutes(x *authHTTP) {
	if h.drops == nil {
		return
	}
	g := h.router.Group("", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()
		c.Request = c.Request.WithContext(ctx)
		c.Next()
	})
	g.GET("/drops", h.listDrops)
	g.GET("/drops/:slug", h.listDrops)
	g.GET("/me/drops", x.bearer, h.listDrops)
	w := g.Group("/workspace/brands/:id/drops", x.bearer, h.managementReady)
	w.GET("", h.listDrops)
	w.GET("/:drop_id", h.dropDetail)
	w.GET("/products", h.dropOptions)
	w.GET("/:drop_id/products", h.dropOptions)
	w.POST("", h.changeDrop("create"))
	w.DELETE("/:drop_id/cover", h.changeDrop("delete_cover"))
	w.PUT("/:drop_id", h.changeDrop("edit"))
	for _, a := range []string{"schedule", "reschedule", "cancel", "archive"} {
		w.POST("/:drop_id/"+a, h.changeDrop(a))
	}
}
func (h *Handler) listDrops(c *gin.Context) {
	q := usecase.DropQuery{Limit: 20, Slug: c.Param("slug")}
	workspace := c.Param("id") != ""
	var uid int64
	if workspace {
		var ok bool
		q.BrandID, ok = resourceID(c)
		if !ok {
			return
		}
		uid = actor(c)
	} else if c.FullPath() == "/me/drops" {
		q.FollowingUser = actor(c)
	}
	invalid := func() { managementHTTPError(c, entities.ErrInvalidValue) }
	args, e := url.ParseQuery(c.Request.URL.RawQuery)
	if e != nil || len(q.Slug) > 80 {
		invalid()
		return
	}
	for k, v := range args {
		if len(v) != 1 || q.Slug != "" {
			invalid()
			return
		}
		switch k {
		case "status":
			q.Status = v[0]
		case "brand_id":
			if workspace {
				invalid()
				return
			}
			q.BrandID, e = strconv.ParseInt(v[0], 10, 64)
			if q.BrandID <= 0 {
				invalid()
				return
			}
		case "limit":
			q.Limit, e = strconv.Atoi(v[0])
		case "offset":
			q.Offset, e = strconv.Atoi(v[0])
		default:
			invalid()
			return
		}
		if e != nil {
			invalid()
			return
		}
	}
	private, public, e := h.drops.List(c.Request.Context(), uid, q, workspace)
	if e != nil {
		managementHTTPError(c, e)
		return
	}
	if workspace {
		c.JSON(200, gin.H{"items": private})
	} else if q.Slug != "" {
		d := public[0]
		cards := make([]productCardResponse, 0, len(d.Cards))
		for _, card := range d.Cards {
			cards = append(cards, productCardDTO(card))
		}
		c.JSON(200, struct {
			usecase.PublicDrop
			Cards []productCardResponse `json:"cards"`
		}{d, cards})
	} else {
		c.JSON(200, gin.H{"items": public})
	}
}
func (h *Handler) changeDrop(action string) gin.HandlerFunc {
	return func(c *gin.Context) {
		brand, id, ok := dropResource(c)
		if !ok {
			return
		}
		cmd := usecase.DropCommand{Action: action}
		code := 200
		switch action {
		case "create":
			code = 201
			if !decodeUserRequest(c, &cmd.Fields) {
				return
			}
		case "edit":
			var body struct {
				entities.DropFields
				Version int64 `json:"version"`
			}
			if !decodeUserRequest(c, &body) {
				return
			}
			cmd.Fields = body.DropFields
			cmd.Version = body.Version
		case "reschedule":
			var body struct {
				Version   int64     `json:"version"`
				ReleaseAt time.Time `json:"release_at"`
			}
			if !decodeUserRequest(c, &body) {
				return
			}
			cmd.Version = body.Version
			cmd.Fields.ReleaseAt = body.ReleaseAt
		default:
			var body struct {
				Version int64 `json:"version"`
			}
			if !decodeUserRequest(c, &body) {
				return
			}
			cmd.Version = body.Version
		}
		d, err := h.drops.Change(c.Request.Context(), actor(c), brand, id, cmd)
		if err != nil {
			managementHTTPError(c, err)
			return
		}
		c.JSON(code, d)
	}
}

func dropResource(c *gin.Context) (int64, int64, bool) {
	brand, ok := resourceID(c)
	if !ok {
		return 0, 0, false
	}
	if c.Param("drop_id") == "" {
		return brand, 0, true
	}
	id, e := strconv.ParseInt(c.Param("drop_id"), 10, 64)
	if e != nil || id <= 0 {
		managementHTTPError(c, entities.ErrInvalidValue)
		return 0, 0, false
	}
	return brand, id, true
}
func (h *Handler) dropDetail(c *gin.Context) {
	brand, id, ok := dropResource(c)
	if !ok {
		return
	}
	d, e := h.drops.Detail(c.Request.Context(), actor(c), brand, id)
	if e != nil {
		managementHTTPError(c, e)
		return
	}
	c.JSON(200, d)
}
func (h *Handler) dropOptions(c *gin.Context) {
	brand, id, ok := dropResource(c)
	if !ok {
		return
	}
	q := usecase.DropSelection{Limit: 20}
	args, e := url.ParseQuery(c.Request.URL.RawQuery)
	if e != nil {
		managementHTTPError(c, entities.ErrInvalidValue)
		return
	}
	for k, v := range args {
		if len(v) != 1 {
			managementHTTPError(c, entities.ErrInvalidValue)
			return
		}
		switch k {
		case "q":
			q.Search = v[0]
		case "limit":
			q.Limit, e = strconv.Atoi(v[0])
		case "offset":
			q.Offset, e = strconv.Atoi(v[0])
		case "eligible_only":
			if v[0] != "true" && v[0] != "false" {
				e = entities.ErrInvalidValue
			}
			q.EligibleOnly = v[0] == "true"
		default:
			e = entities.ErrInvalidValue
		}
		if e != nil {
			managementHTTPError(c, entities.ErrInvalidValue)
			return
		}
	}
	out, e := h.drops.Options(c.Request.Context(), actor(c), brand, id, q)
	if e != nil {
		managementHTTPError(c, e)
		return
	}
	c.JSON(200, out)
}
