package handler

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/config"
	"srez/internal/usecase"
)

type qrHTTP struct {
	store   usecase.QRStore
	origin  string
	secure  bool
	mu      sync.Mutex
	minute  int64
	counts  map[string]int
	renders chan struct{}
}

func (h *Handler) SetQR(store usecase.QRStore, cfg config.Auth) {
	h.qr = &qrHTTP{store: store, origin: cfg.Origin, secure: !cfg.LocalHTTP, renders: make(chan struct{}, 4)}
}
func (h *Handler) qrRoutes(x *authHTTP) {
	if h.qr == nil {
		return
	}
	h.router.GET("/q/:code", h.qr.redirect)
	h.router.GET("/brands/:slug/placard.png", h.publicBrandPlacard)
	h.router.GET("/brands/:slug/qr", x.bearer, h.managementReady, h.manageQR)
	h.router.POST("/brands/:id/qr", x.bearer, h.managementReady, h.manageQR)
	h.router.PATCH("/brands/:id/qr/:qr", x.bearer, h.managementReady, h.manageQR)
	h.router.GET("/brands/:slug/qr/:qr/:format", x.bearer, h.managementReady, h.manageQR)
}

// publicBrandPlacard generates a QR code for the public storefront URL. The
// brand lookup deliberately uses the same active-brand service as GET /brands/:slug.
func (h *Handler) publicBrandPlacard(c *gin.Context) {
	slug := c.Param("slug")
	if !brandSlugPattern.MatchString(slug) {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	brand, err := h.brands.Get(c.Request.Context(), slug)
	if errors.Is(err, usecase.ErrBrandNotFound) {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	if err != nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	select {
	case h.qr.renders <- struct{}{}:
		defer func() { <-h.qr.renders }()
	default:
		c.AbortWithStatus(http.StatusTooManyRequests)
		return
	}
	storefrontURL := strings.TrimRight(h.qr.origin, "/") + "/brands/" + brand.Slug()
	data, err := qrImage(storefrontURL, "png")
	if err != nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.Header("Content-Location", storefrontURL)
	c.Header("X-Srez-Brand-Id", strconv.FormatInt(brand.ID(), 10))
	c.Header("Cache-Control", "public, max-age=300")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "image/png", data)
}

func visitCookie(brand int64) string { return "srez_qr_" + strconv.FormatInt(brand, 10) }
func visitDigest(c *gin.Context, brand int64) []byte {
	cookie, err := c.Request.Cookie(visitCookie(brand))
	if err != nil || len(cookie.Value) != 64 {
		return nil
	}
	sum := sha256.Sum256([]byte(cookie.Value))
	return sum[:]
}

// Bound counted traffic, never block the public storefront. No IP or device ID.
func (q *qrHTTP) countable(c *gin.Context, code string) bool {
	ua := strings.ToLower(c.Request.UserAgent())
	if ua == "" || strings.Contains(ua, "bot") || strings.Contains(ua, "spider") || strings.Contains(ua, "crawler") || strings.Contains(ua, "preview") || c.GetHeader("Purpose") != "" || c.GetHeader("Sec-Purpose") != "" {
		return false
	}
	if dest := c.GetHeader("Sec-Fetch-Dest"); dest != "" && dest != "document" {
		return false
	}
	if _, err := c.Request.Cookie("srez_qr_recent"); err == nil {
		return false
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	minute := time.Now().Unix() / 60
	if minute != q.minute {
		q.minute = minute
		q.counts = make(map[string]int)
	}
	if q.counts[code] >= 120 || (q.counts[code] == 0 && len(q.counts) >= 4096) {
		return false
	}
	q.counts[code]++
	return true
}
func (q *qrHTTP) redirect(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Header("Referrer-Policy", "no-referrer")
	code := c.Param("code")
	if len(code) != 32 {
		c.AbortWithStatus(404)
		return
	}
	if _, err := hex.DecodeString(code); err != nil {
		c.AbortWithStatus(404)
		return
	}
	// Resolve before budgeting so nonexistent codes cannot crowd out real visits.
	brand, slug, err := q.store.ResolveQR(c.Request.Context(), code, nil)
	if errors.Is(err, usecase.ErrResourceHidden) {
		c.AbortWithStatus(404)
		return
	}
	if err != nil || !brandSlugPattern.MatchString(slug) {
		c.AbortWithStatus(500)
		return
	}
	var token string
	if q.countable(c, code) {
		var buf [32]byte
		if _, err := rand.Read(buf[:]); err != nil {
			c.AbortWithStatus(500)
			return
		}
		token = hex.EncodeToString(buf[:])
		sum := sha256.Sum256([]byte(token))
		brand, slug, err = q.store.ResolveQR(c.Request.Context(), code, sum[:])
	}
	if errors.Is(err, usecase.ErrResourceHidden) {
		c.AbortWithStatus(404)
		return
	}
	if err != nil || !brandSlugPattern.MatchString(slug) {
		c.AbortWithStatus(500)
		return
	}
	if token != "" {
		http.SetCookie(c.Writer, &http.Cookie{Name: visitCookie(brand), Value: token, Path: "/api/me/follows/" + strconv.FormatInt(brand, 10), MaxAge: 86400, HttpOnly: true, Secure: q.secure, SameSite: http.SameSiteLaxMode})
		http.SetCookie(c.Writer, &http.Cookie{Name: "srez_qr_recent", Value: "1", Path: "/q/" + code, MaxAge: 30, HttpOnly: true, Secure: q.secure, SameSite: http.SameSiteLaxMode})
	}
	c.Redirect(302, "/brands/"+slug)
}

func (h *Handler) manageQR(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	var id, before int64
	var err error
	if raw := c.Param("qr"); raw != "" {
		id, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			c.AbortWithStatus(400)
			return
		}
	}
	if raw := c.Query("before"); raw != "" {
		before, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || before < 1 || id != 0 {
			c.AbortWithStatus(400)
			return
		}
	}
	var change *usecase.QRChange
	if c.Request.Method != "GET" {
		change = &usecase.QRChange{}
		if !decodeUserRequest(c, change) {
			return
		}
	}
	rows, err := h.management.BrandQR(c.Request.Context(), actor(c), brand, id, before, change)
	if err != nil {
		managementHTTPError(c, err)
		return
	}
	if change != nil {
		c.Status(204)
		return
	}
	for i := range rows {
		rows[i].URL = h.qr.origin + "/q/" + rows[i].Code
	}
	if id == 0 {
		c.JSON(200, rows)
		return
	}
	format := c.Param("format")
	mime := map[string]string{"png": "image/png", "svg": "image/svg+xml"}[format]
	if mime == "" {
		c.AbortWithStatus(404)
		return
	}
	select {
	case h.qr.renders <- struct{}{}:
		defer func() { <-h.qr.renders }()
	default:
		c.AbortWithStatus(429)
		return
	}
	data, err := qrImage(rows[0].URL, format)
	if err != nil {
		c.AbortWithStatus(500)
		return
	}
	c.Header("Content-Disposition", "attachment; filename=srez-"+strconv.FormatInt(id, 10)+"."+format)
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(200, mime, data)
}
