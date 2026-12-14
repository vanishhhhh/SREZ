package handler

import (
	"bytes"
	"image/png"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"srez/internal/config"
)

func TestPublicBrandPlacard(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := newTestCatalogHandler()
	h.SetQR(nil, config.Auth{Origin: "https://srez.remz.biz"})
	h.router.GET("/brands/:slug/placard.png", h.publicBrandPlacard)

	req := httptest.NewRequest("GET", "/brands/srez-studio/placard.png", nil)
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if res.Code != 200 {
		t.Fatalf("status = %d, want 200: %s", res.Code, res.Body.String())
	}
	if got := res.Header().Get("Content-Type"); got != "image/png" {
		t.Fatalf("content type = %q", got)
	}
	if got := res.Header().Get("Content-Location"); got != "https://srez.remz.biz/brands/srez-studio" {
		t.Fatalf("content location = %q", got)
	}
	if got := res.Header().Get("X-Srez-Brand-Id"); got != "1" {
		t.Fatalf("brand id = %q, want stable public brand id 1", got)
	}
	img, err := png.Decode(bytes.NewReader(res.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if img.Bounds().Dx() != 2048 || img.Bounds().Dy() != 2048 {
		t.Fatalf("invalid placard PNG bounds: %v", img.Bounds())
	}
	verifyQR(t, img, "https://srez.remz.biz/brands/srez-studio")
}

func TestPublicBrandPlacardUsesOnlyActivePublicBrandAndRenderBudget(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := newTestCatalogHandler()
	h.SetQR(nil, config.Auth{Origin: "https://srez.remz.biz"})
	h.router.GET("/brands/:slug/placard.png", h.publicBrandPlacard)

	for path, want := range map[string]int{"/brands/missing-brand/placard.png": 404, "/brands/INVALID/placard.png": 400} {
		res := httptest.NewRecorder()
		h.ServeHTTP(res, httptest.NewRequest("GET", path, nil))
		if res.Code != want {
			t.Errorf("GET %s status = %d, want %d", path, res.Code, want)
		}
	}

	for i := 0; i < cap(h.qr.renders); i++ {
		h.qr.renders <- struct{}{}
	}
	res := httptest.NewRecorder()
	h.ServeHTTP(res, httptest.NewRequest("GET", "/brands/srez-studio/placard.png", nil))
	if res.Code != 429 {
		t.Fatalf("render saturation status = %d, want 429", res.Code)
	}
}
