package handler

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"srez/internal/config"
	"srez/internal/security"
	"srez/internal/usecase"
)

type telemetrySpy struct {
	calls int
	user  int64
	guest string
}

func (s *telemetrySpy) InsertTelemetry(_ context.Context, user int64, guest string, _ []usecase.DiscoveryEvent) error {
	s.calls++
	s.user = user
	s.guest = guest
	return nil
}
func TestDiscoveryHTTP(t *testing.T) {
	h := New(nil, nil, nil)
	s := &telemetrySpy{}
	h.SetDiscovery(s)
	h.discoveryRoutes(&authHTTP{cfg: config.Auth{Origin: "http://localhost", LocalHTTP: true, CSRFKey: make([]byte, 32)}})
	send := func(body, origin, auth, cookie string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/discovery/events", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		if auth != "" {
			r.Header.Set("Authorization", auth)
		}
		if cookie != "" {
			r.Header.Set("Cookie", cookie)
		}
		w := httptest.NewRecorder()
		h.router.ServeHTTP(w, r)
		return w
	}
	origin := "http://localhost"
	good := fmt.Sprintf(`{"events":[{"schema_version":1,"event_id":"0123456789abcdef0123456789abcdef","request_id":"0123456789abcdef0123456789abcdef","product_id":1,"event_type":"product_click","source":"catalog","position":1,"sort":"recommended","occurred_at_ms":%d}]}`, time.Now().UnixMilli())
	for _, bad := range []string{"{}", good + "{}", strings.Replace(good, "schema_version", "Schema_version", 1), strings.Replace(good, "[{", `[{"user_id":9,`, 1), strings.Replace(good, "[{", `[{"position":2,`, 1), strings.Replace(good, "product_click", "purchase_confirmed", 1), strings.Replace(good, "recommended", "x' OR true", 1)} {
		if w := send(bad, origin, "", ""); w.Code != 400 {
			t.Fatalf("invalid input returned %d", w.Code)
		}
	}
	if send(good, "https://other.invalid", "", "").Code != 403 || send(good, origin, "invalid", "").Code != 401 || send(strings.Repeat("x", 8193), origin, "", "").Code != 413 || s.calls != 0 {
		t.Fatal("boundary")
	}
	w := send(good, origin, "", "")
	if w.Code != 204 || s.user != 0 || len(s.guest) != 32 {
		t.Fatal("guest")
	}
	cookie := w.Result().Cookies()[0]
	old := s.guest
	if !cookie.HttpOnly || send(good, origin, "", cookie.String()).Code != 204 || s.guest != old {
		t.Fatal("guest continuity")
	}
	if send(good, origin, "", cookie.Name+"="+cookie.Value+"x").Code != 204 || s.guest == old {
		t.Fatal("forged cookie")
	}
	for range 60 {
		w = send(good, origin, "", "")
	}
	if w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatal("rate limit")
	}
}

func TestDiscoveryBearerOwnership(t *testing.T) {
	_, tokens := secureHandler(t)
	h := New(nil, nil, nil)
	s := &telemetrySpy{}
	h.SetDiscovery(s)
	cfg := config.Auth{Origin: "http://127.0.0.1:8080", LocalHTTP: true}
	if err := h.EnableAuth(usecase.NewAuth(noAuthRepo{}, security.NewPasswords(1), tokens), tokens, cfg); err != nil {
		t.Fatal(err)
	}
	token, _ := tokens.Issue(73, security.Random())
	c := pvmHTTPClient{t: t, h: h, token: token}
	body := fmt.Sprintf(`{"events":[{"schema_version":1,"event_id":"0123456789abcdef0123456789abcdef","request_id":"0123456789abcdef0123456789abcdef","product_id":1,"event_type":"product_view","source":"direct","occurred_at_ms":%d}]}`, time.Now().UnixMilli())
	c.call("POST", "/discovery/events", body, 204)
	if s.user != 73 || s.guest != "" || s.calls != 1 {
		t.Fatal("untrusted identity")
	}
	c.call("POST", "/discovery/events", strings.Replace(body, "[{", `[{"user_id":1,`, 1), 400)
	c.call("GET", "/discovery/events", "", 404)
}

func TestDiscoveryRejectsAmbiguousIdentity(t *testing.T) {
	h := New(nil, nil, nil)
	s := &telemetrySpy{}
	h.SetDiscovery(s)
	h.discoveryRoutes(&authHTTP{cfg: config.Auth{Origin: "https://shop.example", CSRFKey: make([]byte, 32)}})
	for _, key := range []string{"Authorization", "Origin", "Sec-Fetch-Site", "Content-Type", "Cookie"} {
		req := httptest.NewRequest("POST", "/discovery/events", nil)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "https://shop.example")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		if key == "Authorization" {
			req.Header.Add(key, "Bearer invalid")
		}
		if key == "Cookie" {
			name := config.Auth{}.RefreshCookieName() + "_discovery"
			req.Header.Set("Cookie", name+"=one; "+name+"=two")
		} else {
			req.Header.Add(key, "different")
		}
		w := httptest.NewRecorder()
		h.router.ServeHTTP(w, req)
		if w.Code != 400 || s.calls != 0 {
			t.Fatal(key, w.Code)
		}
	}
}

func TestDiscoveryDisabled(t *testing.T) {
	h := New(nil, nil, nil)
	h.discoveryRoutes(&authHTTP{})
	req := httptest.NewRequest("POST", "/discovery/events", strings.NewReader("{}"))
	w := httptest.NewRecorder()
	h.router.ServeHTTP(w, req)
	if w.Code != 404 || len(w.Result().Cookies()) != 0 {
		t.Fatal("disabled route", w.Code)
	}
}
