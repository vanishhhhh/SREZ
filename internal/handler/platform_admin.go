package handler

import (
	"context"
	"log"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"srez/internal/usecase"
)

func (h *Handler) SetPlatformAdmin(a *usecase.PlatformAdmin) { h.platform = a }

func (h *Handler) platformRoutes(x *authHTTP) {
	if h.platform == nil {
		return
	}
	g := h.router.Group("/admin", platformAudit, x.bearer)
	g.GET("/me", h.platformRead(usecase.PlatformMe))
	g.GET("/dashboard", h.platformRead(usecase.PlatformDashboard))
	g.GET("/orders", h.platformRead(usecase.PlatformOrders))
	g.GET("/orders/:id", h.platformRead(usecase.PlatformOrder))
	g.GET("/brand-options", h.platformRead(usecase.PlatformBrandOptions))
	g.GET("/brands", h.platformRead(usecase.PlatformBrands))
	g.GET("/brands/:id", h.platformRead(usecase.PlatformBrand))
}

// Never log raw paths, credentials, query values, bodies or database errors.
func platformAudit(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Next()
	id, _ := platformNumber(c.Param("id"))
	log.Printf("platform_read actor=%d route=%s target=%d status=%d", c.GetInt64("auth_user_id"), c.FullPath(), id, c.Writer.Status())
}

func (h *Handler) platformRead(action usecase.PlatformAction) gin.HandlerFunc {
	return func(c *gin.Context) {
		f := platformFilter(action, c.Param("id"), c.Request.URL.RawQuery)
		ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
		defer cancel()
		data, err := h.platform.Read(ctx, actor(c), action, f)
		if err != nil {
			managementHTTPError(c, err)
			return
		}
		c.JSON(200, data)
	}
}

func platformNumber(s string) (int64, bool) {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n <= 0 || strconv.FormatInt(n, 10) != s {
		return 0, false
	}
	return n, true
}

func platformFilter(action usecase.PlatformAction, id, raw string) usecase.PlatformFilter {
	bad := usecase.PlatformFilter{Invalid: true}
	f := usecase.PlatformFilter{Limit: 20}
	if len(raw) > 1024 {
		return bad
	}
	q, err := url.ParseQuery(raw)
	if err != nil {
		return bad
	}
	if action == usecase.PlatformBrand || action == usecase.PlatformOrder {
		var ok bool
		if f.ID, ok = platformNumber(id); !ok {
			return bad
		}
	}
	for key, values := range q {
		if len(values) != 1 || values[0] == "" {
			return bad
		}
		v := values[0]
		switch key {
		case "cursor", "limit":
			if action != usecase.PlatformOrders && action != usecase.PlatformBrands && action != usecase.PlatformBrandOptions {
				return bad
			}
			n, ok := platformNumber(v)
			if !ok {
				return bad
			}
			if key == "cursor" {
				f.Before = n
			} else {
				if n > 50 {
					return bad
				}
				f.Limit = int(n)
			}
		case "from", "until":
			if action != usecase.PlatformBrand && action != usecase.PlatformOrders && action != usecase.PlatformDashboard && action != usecase.PlatformBrands {
				return bad
			}
			date, err := time.Parse(time.DateOnly, v)
			if err != nil || date.Year() < 1 {
				return bad
			}
			if key == "from" {
				f.From = v
			} else {
				f.Until = v
			}
		case "brand_id":
			if action != usecase.PlatformBrandOptions && action != usecase.PlatformOrders && action != usecase.PlatformDashboard && action != usecase.PlatformBrands {
				return bad
			}
			n, ok := platformNumber(v)
			if !ok {
				return bad
			}
			f.BrandID = n
		case "q":
			if (action != usecase.PlatformBrands && action != usecase.PlatformBrandOptions) || len([]rune(v)) > 100 || strings.ContainsRune(v, 0) || !utf8.ValidString(v) {
				return bad
			}
			f.Search = strings.TrimSpace(v)
			if f.Search == "" {
				return bad
			}
		case "sort":
			if action == usecase.PlatformBrands && v == "activity" {
				f.Activity = true
				continue
			}
			if action != usecase.PlatformOrders || (v != "asc" && v != "desc") {
				return bad
			}
			f.Ascending = v == "asc"
		case "capture":
			if action != usecase.PlatformOrders || (v != "simulation" && v != "test_capture") {
				return bad
			}
			f.Capture = v
		default:
			if action == usecase.PlatformBrands && key == "status" && slices.Contains([]string{"active", "draft", "suspended"}, v) {
				f.Status = v
				continue
			}
			if action != usecase.PlatformOrders {
				return bad
			}
			switch key {
			case "order_id", "brand_order_id":
				n, ok := platformNumber(v)
				if !ok {
					return bad
				}
				switch key {
				case "order_id":
					f.OrderID = n
				case "brand_order_id":
					f.BrandOrderID = n
				}
			case "status":
				if !slices.Contains([]string{"unpaid", "paid", "expired", "cancelled"}, v) {
					return bad
				}
				f.Status = v
			case "payment_state":
				if !slices.Contains([]string{"unpaid", "pending", "paid", "refund_pending", "partially_refunded", "refunded", "manual_review"}, v) {
					return bad
				}
				f.PaymentState = v
			default:
				return bad
			}
		}
	}
	if (f.Activity && f.Before > 0) || (f.Until != "" && f.From >= f.Until) {
		return bad
	}
	return f
}
