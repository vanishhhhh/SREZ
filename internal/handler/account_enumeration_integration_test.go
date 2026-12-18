package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"srez/internal/config"
	"srez/internal/security"
	"srez/internal/storage/postgresql"
	"srez/internal/testsupport"
	"srez/internal/usecase"
)

type blockedVerification struct {
	testsupport.Inbox
	calls    atomic.Int32
	release  chan struct{}
	timedOut atomic.Bool
}

func (m *blockedVerification) SendVerification(ctx context.Context, to, link string) error {
	m.calls.Add(1)
	if err := m.Inbox.SendVerification(ctx, to, link); err != nil {
		return err
	}
	select {
	case <-m.release:
		return nil
	case <-ctx.Done():
		m.timedOut.Store(true)
		return ctx.Err()
	}
}

func registrationBody(email, username string) string {
	return fmt.Sprintf(`{"email":%q,"username":%q,"display_name":"Synthetic","password":"registration fixture","agreement_accepted":true,"agreement_version":%q}`, email, username, usecase.CurrentAgreementVersion)
}

func TestPostgresHTTPRegistrationPrivacy(t *testing.T) {
	_, db := newPVMHTTP(t)
	sender := &blockedVerification{release: make(chan struct{})}
	defer close(sender.release)
	repo := postgresql.NewAuth(db)
	tokens, _ := security.NewTokens(security.Digest("privacy jwt"), security.Digest("privacy csrf"), "srez", "api")
	policy := usecase.VerificationPolicy{IPMinute: 4, IPHour: 5, AccountHour: 5}
	v := usecase.NewEmailVerification(repo, sender, "http://127.0.0.1:8080", security.Digest("privacy ip"), policy)
	auth := usecase.NewAuth(repo, security.NewPasswords(2), tokens, v)
	h := NewWithUsers(usecase.NewUsers(postgresql.NewUsers(db)))
	if err := h.EnableAuth(auth, tokens, config.Auth{Origin: "http://127.0.0.1:8080", LocalHTTP: true, Attempts: 50}); err != nil {
		t.Fatal(err)
	}
	c := pvmHTTPClient{t: t, h: h}
	const email = "privacy@example.test"
	var first *httptest.ResponseRecorder
	register := func(label, address, name string) {
		t.Helper()
		start := time.Now()
		r := c.call("POST", "/auth/register", registrationBody(address, name), 202)
		t.Logf("%s status=%d bytes=%d elapsed=%v", label, r.Code, r.Body.Len(), time.Since(start))
		if time.Since(start) < challengeResponseFloor {
			t.Fatal("registration skipped the common response floor")
		}
		if first == nil {
			first = r
		}
		if r.Body.String() != `{"message":"Registration request accepted.","resend_after_seconds":60}` ||
			!reflect.DeepEqual(first.Header(), r.Header()) || r.Header().Get("Cache-Control") != "no-store" || len(r.Result().Cookies()) != 0 {
			t.Fatal("registration response varies or reveals account details")
		}
	}
	register("fresh", email, "privacy_user")
	raw := sender.Token(email)
	if !security.ValidRandom(raw) || sender.timedOut.Load() {
		t.Fatal("HTTP waited for SMTP or challenge missing")
	}
	register("pending", " PRIVACY@example.test ", "a_different_name")
	register("repeat", email, "privacy_user")
	missing := c.call("POST", "/auth/login", `{"identifier":"missing@example.test","password":"registration fixture"}`, 401)
	pending := c.call("POST", "/auth/login", `{"identifier":"privacy@example.test","password":"registration fixture"}`, 401)
	if pending.Body.String() != missing.Body.String() || !reflect.DeepEqual(pending.Header(), missing.Header()) {
		t.Fatal("login disclosed pending state")
	}
	tokenOnly := c.call("POST", "/auth/verify-email", `{"token":"`+raw+`"}`, 400)
	if !strings.Contains(tokenOnly.Body.String(), "verification password required") {
		t.Fatal("valid token must require an owner password")
	}
	finish := `{"token":"` + raw + `","password":"owner chosen password"}`
	c.call("POST", "/auth/verify-email", finish, 200)
	c.call("POST", "/auth/verify-email", finish, 400)
	register("verified", email, "a_different_name")
	for _, address := range []string{email, "absent@example.test"} {
		limited := c.call("POST", "/auth/register", registrationBody(address, "extra_user"), 429)
		if limited.Header().Get("Retry-After") != "60" {
			t.Fatal("missing IP limit")
		}
	}
	c.call("POST", "/auth/resend-verification", `{"identifier":"absent@example.test"}`, 429)
	var count, charges int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM email_verification_tokens),minute_count FROM email_verification_ip_limits`).Scan(&count, &charges); err != nil || count != 1 || charges != 4 || sender.calls.Load() != 1 {
		t.Fatalf("challenges=%d charges=%d sends=%d err=%v", count, charges, sender.calls.Load(), err)
	}
	c.call("POST", "/auth/login", `{"identifier":"privacy_user","password":"registration fixture"}`, 401)
	c.call("POST", "/auth/login", `{"identifier":"privacy_user","password":"owner chosen password"}`, 200)
}

func TestPostgresHTTPConcurrentRegistrationPrivacy(t *testing.T) {
	h, db := newPVMHTTP(t)
	start := make(chan struct{})
	results := make(chan *httptest.ResponseRecorder, 2)
	for _, name := range []string{"parallel_one", "parallel_two"} {
		go func() {
			r := httptest.NewRequest("POST", "/auth/register", strings.NewReader(registrationBody("parallel@example.test", name)))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Origin", "http://127.0.0.1:8080")
			w := httptest.NewRecorder()
			<-start
			h.ServeHTTP(w, r)
			results <- w
		}()
	}
	close(start)
	a, b := <-results, <-results
	if a.Code != 202 || b.Code != 202 || a.Body.String() != b.Body.String() || !reflect.DeepEqual(a.Header(), b.Header()) {
		t.Fatal("observable registration race")
	}
	var users, challenges, charges int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM users),(SELECT count(*) FROM email_verification_tokens),minute_count FROM email_verification_ip_limits`).Scan(&users, &challenges, &charges); err != nil || users != 1 || challenges != 1 || charges != 2 {
		t.Fatalf("users=%d challenges=%d charges=%d err=%v", users, challenges, charges, err)
	}
}

func TestPostgresHTTPUsernameClaimAfterVerification(t *testing.T) {
	h, db := newPVMHTTP(t)
	c := pvmHTTPClient{t: t, h: h}
	v, _ := testInboxes.Load(h)
	inbox := v.(*testsupport.Inbox)
	const first = "first@example.test"
	const second = "second@example.test"
	for _, email := range []string{first, second} {
		c.call("POST", "/auth/register", registrationBody(email, "Shared_Name"), 202)
	}
	var reserved int
	if err := db.Get(&reserved, `SELECT count(*) FROM users WHERE lower(username)='shared_name'`); err != nil || reserved != 0 {
		t.Fatal("unconfirmed name reserved")
	}
	confirm := func(email, username string, status int) {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"token": inbox.Token(email), "password": "my confirmed password", "username": username})
		r := c.call("POST", "/auth/verify-email", string(body), status)
		if status == 409 && !strings.Contains(r.Body.String(), "verification username unavailable") {
			t.Fatal("missing retry prompt")
		}
	}
	confirm(first, "", 200)
	confirm(second, "", 409)
	confirm(second, "SHARED_NAME", 409)
	confirm(second, "other_name", 200)
	confirm(second, "unused_name", 400)
	for _, name := range []string{"shared_name", "other_name"} {
		c.call("POST", "/auth/login", fmt.Sprintf(`{"identifier":%q,"password":"my confirmed password"}`, name), 200)
	}
}
