package handler

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"srez/internal/usecase"
)

func (h *Handler) SetDiscovery(store usecase.DiscoveryStore) { h.discovery = store }

func (h *Handler) discoveryRoutes(x *authHTTP) {
	if h.discovery == nil {
		return
	}
	// Keep the telemetry budget independent of login and catalog traffic.
	budget := &authHTTP{cfg: x.cfg, attempts: map[string]attempt{}}
	budget.cfg.Attempts = 60
	slots := make(chan struct{}, 4)
	h.router.POST("/discovery/events", x.source, budget.limit, func(c *gin.Context) {
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			c.Header("Retry-After", "1")
			c.AbortWithStatus(503)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
		defer cancel()
		c.Request = c.Request.WithContext(ctx)
		if len(c.Request.Header.Values("Content-Type")) != 1 ||
			len(c.Request.CookiesNamed(x.cfg.RefreshCookieName()+"_discovery")) > 1 ||
			len(c.Request.Header.Values("Origin")) != 1 || len(c.Request.Header.Values("Authorization")) > 1 || len(c.Request.Header.Values("Sec-Fetch-Site")) > 1 {
			c.AbortWithStatus(400)
			return
		}
		if media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type")); err != nil || media != "application/json" {
			c.AbortWithStatus(415)
			return
		}
		if len(c.Request.Header.Values("Authorization")) > 0 {
			x.bearer(c)
			return
		}
		c.Next()
	}, func(c *gin.Context) {
		var batch struct {
			Events []usecase.DiscoveryEvent `json:"events"`
		}
		body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 8192))
		if err != nil {
			c.Status(413)
			return
		}
		if c.Request.URL.RawQuery != "" || checkCanonicalJSON(body, &batch) != nil || json.Unmarshal(body, &batch) != nil {
			c.Status(400)
			return
		}
		user := c.GetInt64("auth_user_id")
		guest := ""
		if user == 0 {
			guest = x.discoveryGuest(c)
		}
		err = usecase.RecordDiscovery(c.Request.Context(), h.discovery, user, guest, batch.Events)
		switch {
		case errors.Is(err, usecase.ErrDiscoveryInput):
			c.Status(400)
		case err != nil:
			c.Status(503)
		default:
			c.Status(204)
		}
	})
}

// A browser session cookie has no authorization value. Only a separate
// domain-separated pseudonym, never the cookie or its signature, enters storage.
func (x *authHTTP) discoveryGuest(c *gin.Context) string {
	name := x.cfg.RefreshCookieName() + "_discovery"
	mac := func(domain, value string) string {
		m := hmac.New(sha256.New, x.cfg.CSRFKey)
		m.Write([]byte("discovery:" + domain + ":" + value))
		return hex.EncodeToString(m.Sum(nil)[:16])
	}
	raw, _ := c.Cookie(name)
	id, sig, _ := strings.Cut(raw, ".")
	if len(id) != 32 || !hmac.Equal([]byte(sig), []byte(mac("cookie", id))) {
		var b [16]byte
		rand.Read(b[:])
		id = hex.EncodeToString(b[:])
		http.SetCookie(c.Writer, &http.Cookie{Name: name, Value: id + "." + mac("cookie", id), Path: "/", HttpOnly: true, Secure: !x.cfg.LocalHTTP, SameSite: http.SameSiteLaxMode})
	}
	return mac("guest", id)
}
