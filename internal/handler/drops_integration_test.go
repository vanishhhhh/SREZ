package handler

import (
	"fmt"
	"srez/internal/usecase"
	"strings"
	"testing"

	"srez/internal/entities"
)

func TestDropHTTP(t *testing.T) {
	h, _ := newPVMHTTP(t)
	owner, _ := pvmAccount(t, h, "drop_owner")
	other, _ := pvmAccount(t, h, "drop_other")
	guest := pvmHTTPClient{t: t, h: h}
	b := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Drop Brand","slug":"drop-brand"}`, 201))
	path := fmt.Sprintf("/workspace/brands/%d/drops", b.ID)
	guest.call("GET", path, "", 401)
	guest.call("GET", "/me/drops", "", 401)
	guest.call("GET", "/drops?status=draft", "", 400)
	guest.call("GET", "/drops?limit=1&limit=2", "", 400)
	other.call("GET", path, "", 404)
	owner.call("POST", path, `{"status":"released"}`, 400)
	d := pvmDecode[entities.Drop](t, owner.call("POST", path, `{"title":"Upcoming","slug":"upcoming","release_at":"2099-01-01T10:00:00+03:00","product_ids":[]}`, 201))
	if d.Status != "draft" || d.ReleaseAt.Hour() != 7 {
		t.Fatal(d)
	}
	guest.call("GET", "/drops/upcoming", "", 404)
	path += fmt.Sprintf("/%d", d.ID)
	other.call("POST", path+"/cancel", `{"version":1}`, 404)
	owner.call("POST", path+"/schedule", `{"version":1}`, 409)
	owner.call("POST", path+"/cancel", `{"version":1}`, 200)
}

func TestDropManagementHTTP(t *testing.T) {
	h, db := newPVMHTTP(t)
	owner, uid := pvmAccount(t, h, "capsule_owner")
	other, _ := pvmAccount(t, h, "capsule_other")
	guest := pvmHTTPClient{t: t, h: h}
	b := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Capsule Brand","slug":"capsule-brand"}`, 201))
	if _, e := db.Exec("UPDATE brands SET status='active',description='Active brand',logo_url='https://example.com/logo.jpg' WHERE id=$1", b.ID); e != nil {
		t.Fatal(e)
	}
	path := fmt.Sprintf("/workspace/brands/%d/drops", b.ID)
	p := pvmDecode[productResponse](t, owner.call("POST", "/products", fmt.Sprintf(`{"brand_id":%d,"name":"Capsule Hoodie","description":"Sample","price_kopecks":120000,"category":"hoodie","materials":["cotton"]}`, b.ID), 201))
	body := fmt.Sprintf(`{"title":"Upcoming","slug":"capsule","release_at":"2099-01-01T10:00:00Z","product_ids":[%d]}`, p.ID)
	d := pvmDecode[entities.Drop](t, owner.call("POST", path, body, 201))
	one := fmt.Sprintf("%s/%d", path, d.ID)
	for _, url := range []string{one, path + "/products", one + "/products"} {
		guest.call("GET", url, "", 401)
		other.call("GET", url, "", 404)
	}
	other.call("DELETE", one+"/cover", `{"version":1}`, 404)
	owner.call("GET", path+"/products?limit=51", "", 400)
	options := pvmDecode[usecase.DropOptions](t, owner.call("GET", path+"/products?q=hoodie&limit=1", "", 200))
	if len(options.Items) != 1 || options.Items[0].Reason != "reserved" || options.Items[0].Eligible {
		t.Fatal(options)
	}
	options = pvmDecode[usecase.DropOptions](t, owner.call("GET", one+"/products?eligible_only=true", "", 200))
	if len(options.Items) != 1 || !options.Items[0].Selected || !options.Items[0].Eligible {
		t.Fatal(options)
	}
	detail := pvmDecode[usecase.DropDetail](t, owner.call("GET", one, "", 200))
	if detail.Ready || len(detail.Products) != 1 || detail.Products[0].Ready {
		t.Fatal(detail)
	}
	owner.call("POST", one+"/schedule", `{"version":1}`, 409)
	product := fmt.Sprintf("/products/%d", p.ID)
	color := pvmDecode[managedColorResponse](t, owner.call("POST", product+"/colors", `{"color":"Black"}`, 201))
	pvmLegacyImage(t, h, uid, p.ID, color.ID, "https://example.com/front.jpg", 0)
	owner.call("POST", fmt.Sprintf("%s/colors/%d/variants", product, color.ID), `{"size":"M","stock":1,"sku":""}`, 201)
	detail = pvmDecode[usecase.DropDetail](t, owner.call("GET", one, "", 200))
	if !detail.Ready {
		t.Fatal(detail)
	}
	owner.call("POST", one+"/schedule", `{"version":1}`, 200)
	owner.call("POST", one+"/reschedule", `{"version":2,"release_at":"2000-01-01T00:00:00Z"}`, 409)
	if _, e := db.Exec("UPDATE drops SET last_error='storage',attempt_count=1,next_attempt_at=now() WHERE id=$1", d.ID); e != nil {
		t.Fatal(e)
	}
	w := guest.call("GET", "/drops/capsule", "", 200)
	for _, field := range []string{"last_error", "attempt_count", "next_attempt_at", "product_ids", "version", "cover_media_id"} {
		if strings.Contains(w.Body.String(), field) {
			t.Fatal(field)
		}
	}
	if !strings.Contains(w.Body.String(), "front.jpg") {
		t.Fatal(w.Body)
	}
	if _, e := db.Exec("UPDATE drops SET release_at=now() WHERE id=$1", d.ID); e != nil {
		t.Fatal(e)
	}
	if e := h.drops.Release(t.Context(), usecase.DueDrop{ID: d.ID, BrandID: b.ID}); e != nil {
		t.Fatal(e)
	}
	owner.call("POST", one+"/archive", `{"version":3}`, 200)
	w = guest.call("GET", "/drops/capsule", "", 200)
	for _, field := range []string{`"cards":[{`, `"is_available":true`, `"price_kopecks":120000`, `"brand_slug":"capsule-brand"`} {
		if !strings.Contains(w.Body.String(), field) {
			t.Fatal(field, w.Body)
		}
	}
	w = guest.call("GET", fmt.Sprintf("/drops?brand_id=%d&status=archived", b.ID), "", 200)
	if !strings.Contains(w.Body.String(), "capsule") {
		t.Fatal(w.Body)
	}
	if _, e := db.Exec("UPDATE brands SET status='suspended' WHERE id=$1", b.ID); e != nil {
		t.Fatal(e)
	}
	guest.call("GET", "/drops/capsule", "", 404)
}
