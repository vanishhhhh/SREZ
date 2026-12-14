package handler

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
)

func promoCall(t *testing.T, client pvmHTTPClient, method, path, body, key, match string, want int) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if client.token != "" {
		req.Header.Set("Authorization", "Bearer "+client.token)
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	if match != "" {
		req.Header.Set("If-Match", match)
	}
	out := httptest.NewRecorder()
	client.h.ServeHTTP(out, req)
	if out.Code != want || out.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s %s: got %d %q %s, want %d no-store", method, path, out.Code, out.Header().Get("Cache-Control"), out.Body.String(), want)
	}
	return out
}

func TestPostgresHTTPPromocodeManagement(t *testing.T) {
	h, db := newPVMHTTP(t)
	owner, ownerID := pvmAccount(t, h, "promo_http_owner")
	staff, staffID := pvmAccount(t, h, "promo_http_staff")
	outsider, _ := pvmAccount(t, h, "promo_http_outsider")
	brand := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Promo Brand","slug":"promo-brand"}`, 201))
	other := pvmDecode[brandResponse](t, outsider.call("POST", "/brands", `{"name":"Other Brand","slug":"promo-other"}`, 201))
	brandPath := fmt.Sprintf("/brands/%d", brand.ID)
	path := fmt.Sprintf("/workspace/brands/%d/promocodes", brand.ID)
	otherPath := fmt.Sprintf("/workspace/brands/%d/promocodes", other.ID)
	body := func(code, name string) string {
		return fmt.Sprintf(`{"code":%q,"name":%q,"terms":{"kind":"percent","basis_points":250,"scope":"all_products","starts_at":"2020-01-01T03:00:00+03:00","ends_at":"2050-01-01T00:00:00Z","total_limit":10,"buyer_limit":null}}`, code, name)
	}
	const key = "test-promo-creation-key"
	request := body(" first-20 ", "First deal")
	promoCall(t, pvmHTTPClient{h: h}, "GET", path, "", "", "", 401)
	promoCall(t, owner, "POST", path, request, "", "", 400)
	promoCall(t, owner, "POST", path, strings.Repeat(" ", 8193), key, "", 413)
	promoCall(t, owner, "POST", path, strings.Replace(request, `"basis_points":250`, `"basis_points":250,"basis_points":300`, 1), key, "", 400)
	promoCall(t, owner, "POST", path, strings.Replace(request, `"buyer_limit":null`, `"enabled":true`, 1), key, "", 400)
	promoCall(t, owner, "POST", path, strings.Replace(request, `"buyer_limit":null`, `"first_purchase_only":null`, 1), key, "", 400)
	created := promoCall(t, owner, "POST", path, request, key, "", 201)
	p := pvmDecode[promoResponse](t, created)
	detail := fmt.Sprintf("%s/%d", path, p.ID)
	match := created.Header().Get("ETag")
	if p.ID <= 0 || p.Code != "FIRST-20" || p.Enabled || p.Status != "disabled" || p.Revision != 1 ||
		p.Terms.MinEligibleKopecks != "0" || created.Header().Get("Location") != detail || !promoETagPattern.MatchString(match) {
		t.Fatal("invalid created campaign", p, created.Header())
	}
	if replay := pvmDecode[promoResponse](t, promoCall(t, owner, "POST", path, body("FIRST-20", "First deal"), key, "", 201)); replay.ID != p.ID {
		t.Fatal("normalization changed idempotency identity", replay)
	}
	promoCall(t, owner, "POST", path, body("FIRST-20", "Changed deal"), key, "", 409)
	collision := promoCall(t, outsider, "POST", otherPath, request, "foreign-promo-key", "", 409)
	if pvmDecode[errorResponse](t, collision).Error != "code unavailable" {
		t.Fatal("code conflict disclosed tenant detail")
	}
	promoCall(t, owner, "PUT", detail+"/activation", `{"enabled":true}`, "", match, 403)
	promoCall(t, owner, "PATCH", detail, `{"name":"Draft copy"}`, "", "", 428)
	promoCall(t, owner, "PATCH", detail, `{"name":"Draft copy"}`, "", `*`, 400)
	promoCall(t, owner, "PATCH", detail, `{"code":"CHANGED"}`, "", match, 400)
	draftEdit := promoCall(t, owner, "PATCH", detail, `{"name":"Draft copy"}`, "", match, 200)
	promoCall(t, owner, "PATCH", detail, `{"name":"Stale copy"}`, "", match, 412)

	owner.call("POST", brandPath+"/invitations", `{"username":"promo_http_staff","grants":["editor"]}`, 201)
	staff.call("POST", brandPath+"/invitations/accept", `{}`, 200)
	for _, grants := range []string{`["editor"]`, `["support"]`, `["support","editor"]`} {
		owner.call("PUT", fmt.Sprintf("%s/members/%d/grants", brandPath, staffID), `{"grants":`+grants+`}`, 204)
		promoCall(t, staff, "GET", path, "", "", "", 403)
		promoCall(t, staff, "GET", detail, "", "", "", 403)
		promoCall(t, staff, "GET", detail+"/stats", "", "", "", 404)
		promoCall(t, staff, "POST", path, request, key, "", 403)
		promoCall(t, staff, "PATCH", detail, `{"name":"Staff edit"}`, "", draftEdit.Header().Get("ETag"), 403)
		promoCall(t, staff, "PUT", detail+"/activation", `{"enabled":false}`, "", draftEdit.Header().Get("ETag"), 403)
	}
	foreignDetail := fmt.Sprintf("%s/%d", otherPath, p.ID)
	promoCall(t, outsider, "GET", detail, "", "", "", 404)
	promoCall(t, outsider, "GET", foreignDetail, "", "", "", 404)
	promoCall(t, outsider, "PATCH", foreignDetail, `{"name":"Foreign edit"}`, "", draftEdit.Header().Get("ETag"), 404)
	product := pvmDecode[productResponse](t, outsider.call("POST", "/products", fmt.Sprintf(`{"brand_id":%d,"name":"Foreign product"}`, other.ID), 201))
	selected := body("SCOPED-20", "Selected products")
	selected = strings.Replace(selected, `"scope":"all_products"`, fmt.Sprintf(`"scope":"selected_products","product_ids":[%d]`, product.ID), 1)
	promoCall(t, owner, "POST", path, selected, "cross-tenant-product", "", 404)
	promoCall(t, owner, "POST", path, strings.Replace(selected, fmt.Sprintf("[%d]", product.ID), "[9223372036854775807]", 1), "missing-product-key", "", 404)

	if _, err := db.Exec(`UPDATE brands SET status='active', description='Fixture active brand',logo_url='https://example.com/logo.png' WHERE id=$1`, brand.ID); err != nil {
		t.Fatal(err)
	}
	match = promoCall(t, owner, "GET", detail, "", "", "", 200).Header().Get("ETag")
	active := promoCall(t, owner, "PUT", detail+"/activation", `{"enabled":true}`, "", match, 200)
	p = pvmDecode[promoResponse](t, active)
	if !p.Enabled || p.Status != "active" || p.Revision != 3 {
		t.Fatal("active DTO", p)
	}
	promoCall(t, owner, "PUT", detail+"/activation", `{"enabled":true}`, "", active.Header().Get("ETag"), 200)
	promoCall(t, owner, "POST", path, body("FIRST-21", "Second deal"), "test-promo-second-key", "", 201)
	promoCall(t, owner, "GET", path+"?status=exhausted", "", "", "", 400)
	promoCall(t, owner, "GET", path+"?limit=1&limit=2", "", "", "", 400)
	type page struct {
		Items []promoResponse `json:"items"`
		Next  string          `json:"next_cursor"`
	}
	result := pvmDecode[page](t, promoCall(t, owner, "GET", path+"?q=first&scope=all_products&limit=1", "", "", "", 200))
	if len(result.Items) != 1 || result.Items[0].Code != "FIRST-21" || result.Next == "" {
		t.Fatal("first page", result)
	}
	result = pvmDecode[page](t, promoCall(t, owner, "GET", path+"?status=active&limit=1&cursor="+result.Next, "", "", "", 200))
	if len(result.Items) != 1 || result.Items[0].Code != "FIRST-20" || result.Next != "" {
		t.Fatal("second page/active filter", result)
	}

	for i := range 6 {
		promoCall(t, owner, "POST", path, body(fmt.Sprintf("BUDGET-%d", i), "Budget fixture"), fmt.Sprintf("test-budget-request-%d", i), "", 201)
	}
	limited := promoCall(t, owner, "POST", path, body("BUDGET-LAST", "Rate limited"), "test-budget-denied", "", 429)
	if limited.Header().Get("Retry-After") == "" {
		t.Fatal("rate response omitted Retry-After")
	}

	if _, err := db.Exec(`UPDATE brands SET status='suspended' WHERE id=$1`, brand.ID); err != nil {
		t.Fatal(err)
	}
	suspended := promoCall(t, owner, "GET", detail, "", "", "", 200)
	if got := pvmDecode[promoResponse](t, suspended); got.Status != "disabled" || got.BrandStatus != "suspended" {
		t.Fatal("suspended brand is effectively enabled", got)
	}
	match = suspended.Header().Get("ETag")
	promoCall(t, owner, "POST", path, body("SUSPENDED-20", "Denied creation"), "test-suspended-key", "", 403)
	promoCall(t, owner, "PATCH", detail, `{"name":"Denied edit"}`, "", match, 403)
	promoCall(t, owner, "PUT", detail+"/activation", `{"enabled":true}`, "", match, 403)
	disabled := pvmDecode[promoResponse](t, promoCall(t, owner, "PUT", detail+"/activation", `{"enabled":false}`, "", match, 200))
	if disabled.Enabled || disabled.Revision != 4 {
		t.Fatal("suspended owner cannot disable", disabled)
	}
	if _, err := db.Exec(`DELETE FROM brand_memberships WHERE brand_id=$1 AND user_id=$2`, brand.ID, ownerID); err != nil {
		t.Fatal(err)
	}
	promoCall(t, owner, "POST", path, request, key, "", 404)
	promoCall(t, owner, "GET", detail, "", "", "", 404)
}

func TestPostgresHTTPPromocodeAuthorizationBoundary(t *testing.T) {
	h, db := newPVMHTTP(t)
	owner, ownerID := pvmAccount(t, h, "promo_r1_owner")
	outsider, _ := pvmAccount(t, h, "promo_r1_outsider")
	brand := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Private draft","slug":"promo-r1-draft"}`, 201))
	path := fmt.Sprintf("/workspace/brands/%d/promocodes", brand.ID)
	absent := fmt.Sprintf("/workspace/brands/%d/promocodes", brand.ID+1000)
	workspace := fmt.Sprintf("/brands/%d/manage", brand.ID)
	body := `{"code":"PROMO-R1","name":"Campaign","terms":{"kind":"percent","basis_points":250,"scope":"all_products","starts_at":"2020-01-01T00:00:00Z","ends_at":"2050-01-01T00:00:00Z"}}`
	const key = "promo-r1-original-key"
	created := promoCall(t, owner, "POST", path, body, key, "", 201)
	promo := pvmDecode[promoResponse](t, created)
	detail := fmt.Sprintf("%s/%d", path, promo.ID)

	lockBrand := func() *sqlx.Tx {
		t.Helper()
		tx, err := db.BeginTxx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = tx.Rollback() })
		if _, err = tx.Exec("SELECT id FROM brands WHERE id=$1 FOR UPDATE", brand.ID); err != nil {
			t.Fatal(err)
		}
		return tx
	}
	queueWrite := func(tx *sqlx.Tx, key, payload string) <-chan *httptest.ResponseRecorder {
		t.Helper()
		var pid int
		if err := tx.Get(&pid, "SELECT pg_backend_pid()"); err != nil {
			t.Fatal(err)
		}
		out := make(chan *httptest.ResponseRecorder, 1)
		go func() {
			req := httptest.NewRequest("POST", path, strings.NewReader(payload))
			req.Header.Set("Authorization", "Bearer "+owner.token)
			req.Header.Set("Idempotency-Key", key)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			out <- rec
		}()
		deadline := time.Now().Add(3 * time.Second)
		for {
			var blocked bool
			if err := db.Get(&blocked, `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a
 WHERE $1=ANY(pg_blocking_pids(a.pid)) AND a.query LIKE '%FROM brands%FOR UPDATE%')`, pid); err != nil {
				t.Fatal(err)
			}
			if blocked {
				return out
			}
			select {
			case rec := <-out:
				t.Fatalf("write completed before brand lock released: %d %s", rec.Code, rec.Body)
			default:
			}
			if time.Now().After(deadline) {
				t.Fatal("write did not reach the brand lock")
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	tx := lockBrand()
	if _, err := tx.Exec("UPDATE brands SET status='suspended' WHERE id=$1", brand.ID); err != nil {
		t.Fatal(err)
	}

	missing := promoCall(t, outsider, "GET", absent, "", "", "", 404)
	hidden := promoCall(t, outsider, "GET", path, "", "", "", 404)
	if missing.Body.String() != hidden.Body.String() {
		t.Fatal("hidden tenant response differs from missing tenant")
	}
	promoCall(t, outsider, "GET", detail, "", "", "", 404)
	promoCall(t, outsider, "POST", path, body, "promo-r1-outsider-key", "", 404)
	workspaceCtx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	req := httptest.NewRequest("GET", workspace, nil).WithContext(workspaceCtx)
	req.Header.Set("Authorization", "Bearer "+outsider.token)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatalf("shared Workspace boundary returned %d for the locked foreign brand", rec.Code)
	}

	// These calls must complete while the other transaction still holds its lock.
	read := pvmDecode[promoResponse](t, promoCall(t, owner, "GET", detail, "", "", "", 200))
	if read.BrandStatus != "draft" || read.ID != promo.ID {
		t.Fatal("GET saw uncommitted status", read)
	}
	promoCall(t, owner, "GET", path, "", "", "", 200)

	pending := queueWrite(tx, "promo-r1-second-key", strings.Replace(body, "PROMO-R1", "PROMO-R1-SECOND", 1))
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if rec := <-pending; rec.Code != 403 {
		t.Fatalf("write missed the committed suspension: %d %s", rec.Code, rec.Body)
	}
	read = pvmDecode[promoResponse](t, promoCall(t, owner, "GET", detail, "", "", "", 200))
	if read.BrandStatus != "suspended" {
		t.Fatal("GET missed the committed status", read)
	}
	owner.call("GET", workspace, "", 200)
	if replay := pvmDecode[promoResponse](t, promoCall(t, owner, "POST", path, body, key, "", 201)); replay.ID != promo.ID {
		t.Fatal("replay changed identity", replay)
	}

	tx = lockBrand()
	pending = queueWrite(tx, key, body)
	if _, err := tx.Exec("DELETE FROM brand_memberships WHERE brand_id=$1 AND user_id=$2", brand.ID, ownerID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if rec := <-pending; rec.Code != 404 {
		t.Fatalf("replay missed the committed revocation: %d %s", rec.Code, rec.Body)
	}
	promoCall(t, owner, "GET", detail, "", "", "", 404)
	owner.call("GET", workspace, "", 404)
}
