package handler

import (
	"bytes"
	"fmt"
	"log"
	"strings"
	"testing"

	"srez/internal/usecase"
)

func TestPlatformFilter(t *testing.T) {
	for _, raw := range []string{
		"limit=0", "limit=51", "cursor=-1", "cursor=9223372036854775808",
		"order_id=+1", "order_id=1&order_id=2", "brand_id=0", "brand_order_id=1.5",
		"status=PAID", "payment_state=success", "from=2025-02-29", "from=0000-01-01",
		"until=12-02-2026", "from=2026-02-02&until=2026-02-02", "limit=", "token=foo",
		"status=%ZZ", "status=paid;limit=5", strings.Repeat("&", 1025),
	} {
		if !platformFilter(usecase.PlatformOrders, "", raw).Invalid {
			t.Errorf("accepted %q", raw)
		}
	}
	for _, action := range []usecase.PlatformAction{usecase.PlatformMe, usecase.PlatformOrder, usecase.PlatformBrand, usecase.PlatformBrands, usecase.PlatformDashboard} {
		if !platformFilter(action, "1", "status=paid").Invalid {
			t.Errorf("accepted status for %s", action)
		}
	}
	f := platformFilter(usecase.PlatformOrders, "", "brand_id=3&order_id=1&brand_order_id=2&status=paid&payment_state=refunded&cursor=12&limit=50&from=2024-02-29&until=2024-03-01")
	if f.Invalid || f.BrandID != 3 || f.OrderID != 1 || f.BrandOrderID != 2 || f.Status != "paid" || f.PaymentState != "refunded" || f.Before != 12 || f.Limit != 50 || f.From != "2024-02-29" || f.Until != "2024-03-01" {
		t.Fatal(f)
	}
	if !platformFilter(usecase.PlatformOrder, "-1", "").Invalid || platformFilter(usecase.PlatformBrands, "", "").Limit != 20 {
		t.Fatal("id or limit")
	}
}

func TestPlatformDisabledByDefault(t *testing.T) {
	h := NewWithUsers(nil)
	h.platformRoutes(nil)
	guest := pvmHTTPClient{t: t, h: h}
	guest.call("GET", "/admin/me", "", 404)
}

func TestPostgresPlatformAdminHTTP(t *testing.T) {
	h, db := newPVMHTTP(t)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	guest := pvmHTTPClient{t: t, h: h}
	buyer, buyerID := pvmAccount(t, h, "platform_buyer")
	owner, ownerID := pvmAccount(t, h, "platform_owner")
	for i := 1; i <= 3; i++ {
		owner.call("POST", "/brands", fmt.Sprintf(`{"name":"QA Brand %d","slug":"qa-brand-%d"}`, i, i), 201)
	}
	if _, err := db.Exec("INSERT INTO platform_roles(user_id,role) VALUES($1,'platform_admin')", ownerID); err == nil {
		t.Fatal("owner elevated")
	}
	if _, err := db.Exec("INSERT INTO platform_roles(user_id,role) VALUES($1,'unknown')", buyerID); err == nil {
		t.Fatal("unknown role accepted")
	}
	paths := []string{"/admin/me", "/admin/dashboard", "/admin/orders", "/admin/orders/1", "/admin/brands", "/admin/brands/1", "/admin/brand-options"}
	for _, path := range paths {
		for _, c := range []pvmHTTPClient{guest, buyer, owner} {
			want := 403
			if c.token == "" {
				want = 401
			}
			if c.call("GET", path, "", want).Header().Get("Cache-Control") != "no-store" {
				t.Fatal("cacheable denial")
			}
		}
	}
	staff := func(role string) (pvmHTTPClient, int64) {
		t.Helper()
		old, id := pvmAccount(t, h, role)
		exec("INSERT INTO platform_roles(user_id,role) VALUES($1,$2)", id, role)
		old.call("GET", "/admin/me", "", 401)
		return pvmLogin(t, h, role)
	}
	admin, adminID := staff("platform_admin")
	viewer, viewerID := staff("platform_viewer")
	viewer.call("GET", "/admin/brands", "", 200)
	viewer.call("GET", "/admin/dashboard", "", 403)
	viewer.call("GET", "/admin/dashboard?limit=1", "", 403)
	for _, role := range []string{"finance_operator", "finance_approver"} {
		c, _ := staff(role)
		c.call("GET", "/admin/brands", "", 403)
		c.call("GET", "/admin/brand-options", "", 403)
		c.call("GET", "/admin/dashboard", "", 403)
		me := pvmDecode[usecase.PlatformIdentity](t, c.call("GET", "/admin/me", "", 200))
		if me.Role != role || len(me.Permissions) != 1 || me.Permissions[0] != "platform.orders.read" {
			t.Fatal(me)
		}
		c.call("GET", "/admin/orders", "", 200)
	}
	owner.call("GET", "/workspace/brands/1/dashboard", "", 200)
	admin.call("GET", "/workspace/brands/1/dashboard", "", 404)
	admin.call("POST", "/admin/roles", "{}", 404)
	admin.call("GET", "/admin/orders/999", "", 404)
	admin.call("GET", "/admin/brands/999", "", 404)
	admin.call("GET", "/admin/orders?limit=51", "", 400)
	// Simulate persisted sandbox evidence spanning midnight in Moscow.
	exec(`INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before,payment_sandbox,paid_at)
 VALUES($1,'paid',3000000,'2026-02-01 20:59Z','2026-02-01 21:14Z',true,'2026-02-01 21:01Z')`, buyerID)
	exec(`INSERT INTO brand_orders(order_id,brand_id,created_at) SELECT 1,i,now() FROM generate_series(1,3) i;
 INSERT INTO order_items(order_id,product_variant_id,product_id,brand_id,product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 SELECT 1,i,i,i,'QA','black','S',1,i*500000,i*500000 FROM generate_series(1,3) i;
 INSERT INTO payment_attempts(id,order_id,amount_kopecks,provider_id,status,return_url,provider_captured_at,origin)
 SELECT repeat('a',32),id,total_kopecks,'private-reference','succeeded','https://example.test/secret',paid_at,'yookassa_test' FROM orders;
 INSERT INTO payment_operations(payment_id,operation) VALUES(repeat('a',32),'private-operation')`)
	for _, path := range paths {
		w := admin.call("GET", path, "", 200)
		if w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "private-") || strings.Contains(w.Body.String(), "example.test") {
			t.Fatalf("unsafe response for %s", path)
		}
	}
	detail := pvmDecode[usecase.PlatformOrderDetail](t, viewer.call("GET", "/admin/orders/1", "", 200))
	if len(detail.Brands) != 3 || detail.Total != "3000000" || detail.Basis != "test_capture" || !detail.Verified || len(detail.Events) != 3 {
		t.Fatal(detail)
	}
	for i, b := range detail.Brands {
		if b.BrandID != int64(i+1) || len(b.Items) != 1 || b.Total != fmt.Sprint((i+1)*500000) || b.Items[0].Unit != b.Total {
			t.Fatal(b)
		}
	}
	summary := func(query string) usecase.PlatformSummary {
		return pvmDecode[usecase.PlatformSummary](t, admin.call("GET", "/admin/dashboard"+query, "", 200))
	}
	if s := summary("?until=2026-02-02"); s.Orders != 1 || s.Confirmed != 0 || s.PlatformTurnover.Confirmed != "0" || len(s.Trend) != 1 || s.Trend[0].Date != "2026-02-01" {
		t.Fatal(s)
	}
	if s := summary("?from=2026-02-02"); s.Orders != 0 || s.Confirmed != 1 || s.PlatformTurnover.Confirmed != "3000000" {
		t.Fatal(s)
	}
	if s := summary("?brand_id=2&from=2026-02-02"); len(s.Trend) != 1 || s.Trend[0].PlatformTurnover.Confirmed != "1000000" || s.PlatformTurnover.Confirmed != "1000000" || s.Confirmed != 1 || s.Brands != 1 {
		t.Fatal(s)
	}
	orders := pvmDecode[usecase.PlatformPage[usecase.PlatformOrderRow]](t, admin.call("GET", "/admin/orders?capture=test_capture&from=2026-02-02&sort=asc", "", 200))
	if len(orders.Items) != 1 || orders.Items[0].Quantity != 3 {
		t.Fatal(orders)
	}
	brands := pvmDecode[usecase.PlatformPage[usecase.PlatformBrandRow]](t, admin.call("GET", "/admin/brands?q=brand-2&from=2026-02-02", "", 200))
	if len(brands.Items) != 1 || brands.Items[0].Orders != 0 || brands.Items[0].PlatformTurnover.Confirmed != "1000000" {
		t.Fatal(brands)
	}
	for _, q := range []string{"?from=2026-02-29", "?from=2026-02-02&until=2026-02-01", "?from=2026-02-01&from=2026-02-02"} {
		admin.call("GET", "/admin/brands/2"+q, "", 400)
	}
	for _, day := range []string{"01", "02", "03"} {
		b := pvmDecode[usecase.PlatformBrandRow](t, viewer.call("GET", "/admin/brands/2?from=2026-02-"+day+"&until=2026-02-0"+fmt.Sprint(int(day[1]-'0')+1), "", 200))
		if (b.Orders == 1) != (day == "01") || (b.PlatformTurnover.Confirmed == "1000000") != (day == "02") {
			t.Fatal(b)
		}
	}
	if _, err := db.Exec("UPDATE payment_attempts SET origin='simulation'"); err == nil {
		t.Fatal("origin rewrite")
	}
	exec("DELETE FROM payment_operations; DELETE FROM payment_attempts")
	exec(`INSERT INTO payment_attempts(id,order_id,amount_kopecks,provider_id,status,return_url,provider_captured_at)
 SELECT repeat('a',32),id,total_kopecks,'private-reference','succeeded','https://example.test/secret',paid_at FROM orders`)
	if s := summary(""); s.Confirmed != 0 || s.Simulated != 0 || s.Review != 1 {
		t.Fatal(s)
	}
	exec(`UPDATE payment_attempts SET origin='simulation';
 INSERT INTO payment_operations(payment_id,operation,created_at)
 SELECT repeat('a',32),operation,paid_at FROM orders CROSS JOIN unnest(ARRAY['refund_succeeded','operator_refund_requested','succeeded','create_requested']) operation`)
	if s := summary(""); s.Confirmed != 0 || s.Simulated != 1 {
		t.Fatal(s)
	}
	d := pvmDecode[usecase.PlatformOrderDetail](t, admin.call("GET", "/admin/orders/1", "", 200))
	for i, k := range []string{"order.created", "payment.create_requested", "payment.succeeded", "order.paid", "payment.operator_refund_requested", "payment.refund_succeeded"} {
		if d.Events[i].Kind != k {
			t.Fatal(d.Events)
		}
	}
	exec("UPDATE payment_attempts SET provider_captured_at=NULL")
	for i := 4; i <= 61; i++ {
		owner.call("POST", "/brands", fmt.Sprintf(`{"name":"Sample Brand %d","slug":"sample-brand-%d"}`, i, i), 201)
	}
	for _, q := range []string{"", "&q=Sample+Brand+61", "&brand_id=1", "&q=61"} {
		page := pvmDecode[usecase.PlatformPage[map[string]any]](t, admin.call("GET", "/admin/brand-options?limit=20"+q, "", 200))
		if (q == "" && (len(page.Items) != 20 || page.NextCursor == "")) || (q != "" && len(page.Items) != 1) || len(page.Items[0]) != 2 {
			t.Fatal(page)
		}
	}
	top := pvmDecode[usecase.PlatformPage[usecase.PlatformBrandRow]](t, admin.call("GET", "/admin/brands?sort=activity&limit=5", "", 200))
	if len(top.Items) != 5 || top.Items[0].Orders != 1 {
		t.Fatal(top)
	}
	if s := summary(""); s.Confirmed != 0 || s.PlatformTurnover.Confirmed != "0" || s.Review != 1 {
		t.Fatal(s)
	}
	exec("DELETE FROM platform_roles WHERE user_id=$1", viewerID)
	viewer.call("GET", "/admin/orders/1", "", 403)
	viewer.call("GET", "/profile", "", 200)
	var audit string
	if err := db.Get(&audit, "SELECT string_agg(action,',' ORDER BY id) FROM platform_role_audit WHERE user_id=$1", viewerID); err != nil || audit != "grant,revoke" {
		t.Fatal(audit, err)
	}
	if _, err := db.Exec("DELETE FROM platform_role_audit"); err == nil {
		t.Fatal("mutable audit")
	}
	if _, err := db.Exec("UPDATE platform_roles SET role='finance_operator'"); err == nil {
		t.Fatal("silent role change")
	}
	// A user may become a brand owner after receiving a grant.
	_, id := pvmAccount(t, h, "future_owner")
	exec("INSERT INTO platform_roles(user_id,role) VALUES($1,'platform_viewer')", id)
	former, _ := pvmLogin(t, h, "future_owner")
	former.call("GET", "/admin/me", "", 200)
	former.call("POST", "/brands", `{"name":"New owner","slug":"qa-new-owner"}`, 201)
	former.call("GET", "/admin/me", "", 403)
	former.call("GET", "/admin/orders/1", "", 403)
	var logs bytes.Buffer
	before := log.Writer()
	defer log.SetOutput(before)
	log.SetOutput(&logs)
	admin.call("GET", "/admin/orders/private-path?token=private-value", "", 400)
	log.SetOutput(before)
	if strings.Contains(logs.String(), "private-") || strings.Contains(logs.String(), admin.token) || !strings.Contains(logs.String(), fmt.Sprintf("actor=%d route=/admin/orders/:id target=0 status=400", adminID)) {
		t.Fatal("unsafe or missing audit")
	}
	exec("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1", adminID)
	admin.call("GET", "/admin/me", "", 401)
}
