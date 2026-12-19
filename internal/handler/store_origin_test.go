package handler

import (
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"srez/internal/config"
)

func TestStoreSource(t *testing.T) {
	const root = "https://srez.store"
	const www = "https://www.srez.store"
	for _, tc := range []struct {
		public, origin, site string
		want                 int
	}{
		{root, root, "same-origin", 200},
		{root, www, "same-origin", 200},
		{root, www, "same-site", 403},
		{root, "", "", 403},
		{root, "https://srez.remz.biz", "", 403},
		{root, "http://www.srez.store", "", 403},
		{root, "https://www.srez.store.example", "", 403},
		{"https://srez.remz.biz", www, "", 403},
	} {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest("POST", tc.origin+"/login", nil)
		c.Request.Header.Set("Content-Type", "application/json")
		c.Request.Header.Set("Origin", tc.origin)
		c.Request.Header.Set("Sec-Fetch-Site", tc.site)
		x := authHTTP{cfg: config.Auth{Origin: tc.public}}
		x.source(c)
		if w.Code != tc.want {
			t.Errorf("%+v got %d", tc, w.Code)
		}
	}
}
