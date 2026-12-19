package handler

import (
	"testing"
	"time"

	"srez/internal/usecase"
)

func TestPostgresRegistrationAgreementHTTP(t *testing.T) {
	h, db := newPVMHTTP(t)
	client := pvmHTTPClient{t: t, h: h}
	prefix := `{"email":"agreement@example.com","username":"agreement_test","display_name":"Agreement","password":"agreement password"`
	for _, fields := range []string{
		``,
		`,"agreement_accepted":false,"agreement_version":"2026-12-07"`,
		`,"agreement_accepted":true,"agreement_version":"obsolete"`,
		`,"agreement_accepted":true`,
		`,"agreement_accepted":"true","agreement_version":"2026-12-07"`,
	} {
		client.call("POST", "/auth/register", prefix+fields+`}`, 400)
		var n int
		if err := db.Get(&n, `SELECT count(*) FROM users WHERE email='agreement@example.com'`); err != nil || n != 0 {
			t.Fatalf("rejected registration created user: %d %v", n, err)
		}
	}
	before := time.Now().Add(-time.Minute)
	client.call("POST", "/auth/register", prefix+`,"agreement_accepted":true,"agreement_version":"2026-12-07"}`, 202)
	var saved struct {
		Version  string    `db:"agreement_version"`
		Accepted time.Time `db:"agreement_accepted_at"`
	}
	if err := db.Get(&saved, `SELECT agreement_version,agreement_accepted_at FROM users WHERE email='agreement@example.com'`); err != nil {
		t.Fatal(err)
	}
	if saved.Version != usecase.CurrentAgreementVersion || saved.Accepted.Before(before) || saved.Accepted.After(time.Now().Add(time.Minute)) {
		t.Fatalf("invalid persisted agreement: %+v", saved)
	}
}
