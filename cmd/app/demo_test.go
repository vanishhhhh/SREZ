package main

import (
	"fmt"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
	"srez/internal/config"
	"srez/migrations"
)

func TestDemoDatabaseClassification(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	admin, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schema := fmt.Sprintf("demo_test_%d", time.Now().UnixNano())
	if _, err = admin.Exec("CREATE SCHEMA " + pq.QuoteIdentifier(schema)); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec("DROP SCHEMA " + pq.QuoteIdentifier(schema) + " CASCADE")
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema+",public")
	u.RawQuery = q.Encode()
	db, err := sqlx.Connect("postgres", u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := t.Context()
	if err = migrations.Apply(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`INSERT INTO users(email,username,display_name,password_hash,created_at,updated_at) VALUES ('a@example.test','buyer','Buyer','x',now(),now())`); err != nil {
		t.Fatal(err)
	}
	insert := `INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before,payment_sandbox) VALUES (1,'unpaid',100,now(),now()+interval '15 minutes',$1)`
	if _, err = db.Exec(insert, false); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(insert, true); err != nil {
		t.Fatal(err)
	}
	var demo bool
	if err = db.Get(&demo, `SELECT is_demo FROM orders WHERE id=2`); err != nil || !demo {
		t.Fatalf("sandbox classification: %v %v", demo, err)
	}
	if err = configureDemoDatabase(ctx, db, true); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(insert, false); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = db.Get(&n, `SELECT count(*) FROM orders WHERE NOT is_demo OR NOT payment_sandbox`); err != nil || n != 0 {
		t.Fatalf("unclassified orders: %d %v", n, err)
	}
	if _, err = db.Exec(`UPDATE orders SET is_demo=false WHERE id=1`); err == nil {
		t.Fatal("demo classification was removed")
	}
	if err = configureDemoDatabase(ctx, db, false); err == nil {
		t.Fatal("demo database accepted disabled demo mode")
	}
}

func TestDemoRejectsLiveKeyBeforeDatabaseAccess(t *testing.T) {
	t.Setenv("SREZ_PAYMENTS_ENABLED", "true")
	t.Setenv("SREZ_DEMO_MODE", "true")
	t.Setenv("SREZ_PAYMENTS_MODE", "test")
	t.Setenv("SREZ_PAYMENT_PROVIDER", "yookassa")
	t.Setenv("SREZ_YOOKASSA_SHOP_ID", "12345")
	t.Setenv("SREZ_YOOKASSA_SECRET_KEY", "live_secret_key_123456")
	t.Setenv("SREZ_YOOKASSA_RETURN_ORIGIN", "https://srez.remz.biz")
	if _, _, err := buildPayments(nil, config.Auth{Origin: "https://srez.remz.biz"}); err == nil {
		t.Fatal("live key accepted")
	}
}

func TestAllowedDemoOrigin(t *testing.T) {
	for _, public := range []string{"https://srez.store", "https://srez.remz.biz"} {
		if !allowedDemoOrigin(public, public) {
			t.Errorf("rejected %s", public)
		}
	}
	if allowedDemoOrigin("https://srez.store", "https://srez.remz.biz") ||
		allowedDemoOrigin("https://example.org", "https://example.org") ||
		allowedDemoOrigin("https://srez.store", "https://srez.store/other") {
		t.Fatal("unexpected demo return origin accepted")
	}
}

func TestAllowedPaymentDatabase(t *testing.T) {
	for _, tc := range []struct {
		name       string
		demo, want bool
	}{
		{"srez", false, false}, {"srez", true, true},
		{sandboxDatabase, false, true}, {"other", true, false},
	} {
		if got := allowedPaymentDatabase(tc.name, tc.demo); got != tc.want {
			t.Errorf("%q demo=%v: got %v", tc.name, tc.demo, got)
		}
	}
}
