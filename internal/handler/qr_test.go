package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"srez/internal/usecase"
)

type qrStub struct {
	slug string
	hits int
}

func (s *qrStub) ResolveQR(_ context.Context, code string, digest []byte) (int64, string, error) {
	if code != strings.Repeat("a", 32) {
		return 0, "", usecase.ErrResourceHidden
	}
	if len(digest) == 32 {
		s.hits++
	}
	return 9, s.slug, nil
}
func TestQRRedirect(t *testing.T) {
	store := &qrStub{slug: "brand-now"}
	q := &qrHTTP{store: store, secure: true}
	router := gin.New()
	router.GET("/q/:code", q.redirect)
	get := func(code, ua string, recent bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "https://example.test/q/"+strings.Repeat(code, 32), nil)
		r.Header.Set("User-Agent", ua)
		if recent {
			r.AddCookie(&http.Cookie{Name: "srez_qr_recent", Value: "1"})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	if get("b", "browser", false).Code != 404 || len(q.counts) != 0 {
		t.Fatal("unknown code")
	}
	if get("a", "previewbot", false).Code != 302 || get("a", "browser", true).Code != 302 || store.hits != 0 {
		t.Fatal("filtered traffic")
	}
	w := get("a", "browser", false)
	if w.Code != 302 || w.Header().Get("Location") != "/brands/brand-now" || store.hits != 1 {
		t.Fatal("destination")
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatal("cookies")
	}
	v := cookies[0]
	if !v.HttpOnly || !v.Secure || v.MaxAge != 86400 || v.Path != "/api/me/follows/9" || v.SameSite != http.SameSiteLaxMode || len(v.Value) != 64 {
		t.Fatal("cookie properties")
	}
	store.slug = "//example.org"
	if get("a", "browser", false).Header().Get("Location") != "" {
		t.Fatal("unsafe slug")
	}
}
