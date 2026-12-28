package handler

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"srez/internal/usecase"
)

type directoryProbe struct {
	usecase.Following
	user, offset int64
	only         bool
	search       string
	called       bool
}

func (d *directoryProbe) Directory(_ context.Context, user, brand, offset int64, only bool, search string) ([]usecase.FollowBrand, int64, int64, error) {
	d.user, d.offset, d.only, d.search, d.called = user, offset, only, search, true
	return nil, 0, 0, nil
}

func TestDirectoryRequest(t *testing.T) {
	for _, tc := range []struct {
		query  string
		actor  int64
		code   int
		only   bool
		offset int64
		search string
	}{
		{"?view=following&user_id=12&q=++", 0, 200, false, 0, ""},
		{"?view=following&user_id=12&page=2&q=+A++B+", 7, 200, true, 24, "A B"},
		{"?q=%25_%5C&limit=999", 7, 200, false, 0, "%_\\"},
		{"?q=" + strings.Repeat("x", 101), 0, 400, false, 0, ""},
		{"?q=%ZZ", 0, 400, false, 0, ""},
		{"?q=%FF", 0, 400, false, 0, ""},
		{"?q=a&q=b", 0, 400, false, 0, ""},
		{"?page=1&page=2", 0, 400, false, 0, ""},
		{"?page=", 0, 400, false, 0, ""},
		{"?q=%00", 0, 400, false, 0, ""},
		{"?page=1001", 0, 400, false, 0, ""},
	} {
		probe := new(directoryProbe)
		h := Handler{following: probe, searchSlots: make(chan struct{}, 1)}
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest("GET", "/brand-directory"+tc.query, nil)
		if tc.actor != 0 {
			c.Set("auth_user_id", tc.actor)
		}
		h.directory(c)
		if w.Code != tc.code || probe.called != (tc.code == 200) || probe.user != tc.actor || probe.offset != tc.offset || probe.only != tc.only || probe.search != tc.search || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("%s: %d %+v", tc.query, w.Code, probe)
		}
	}
}

func TestDirectorySearchOverload(t *testing.T) {
	probe := new(directoryProbe)
	h := Handler{following: probe, searchSlots: make(chan struct{}, 1)}
	h.searchSlots <- struct{}{}
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/brand-directory?q=Vale", nil)
	h.directory(c)
	if w.Code != 503 || w.Header().Get("Retry-After") != "1" || probe.called {
		t.Fatal("overloaded search reached repository")
	}
}
