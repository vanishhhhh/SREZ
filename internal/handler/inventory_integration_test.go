package handler

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"srez/internal/usecase"
)

func TestPostgresHTTPInventory(t *testing.T) {
	h, db := newPVMHTTP(t)
	owner, ownerID := pvmAccount(t, h, "inventory_owner")
	staff, staffID := pvmAccount(t, h, "inventory_staff")
	other, _ := pvmAccount(t, h, "inventory_other")
	guest := pvmHTTPClient{t: t, h: h}
	brand := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Inventory brand","slug":"inventory-brand"}`, 201))
	foreign := pvmDecode[brandResponse](t, other.call("POST", "/brands", `{"name":"Other inventory","slug":"other-inventory"}`, 201))
	foreignProduct := pvmDecode[productResponse](t, other.call("POST", "/products", fmt.Sprintf(`{"brand_id":%d,"name":"Foreign stock","description":"Synthetic fixture","price_kopecks":25000,"category":"outerwear","materials":["cotton"]}`, foreign.ID), 201))
	foreignPath := fmt.Sprintf("/products/%d/colors", foreignProduct.ID)
	foreignColor := pvmDecode[managedColorResponse](t, other.call("POST", foreignPath, `{"color":"Blue"}`, 201))
	foreignVariant := pvmDecode[managedVariantResponse](t, other.call("POST", fmt.Sprintf("%s/%d/variants", foreignPath, foreignColor.ID), `{"size":"M","stock":7,"sku":"FOREIGN-1"}`, 201))
	product := pvmDecode[productResponse](t, owner.call("POST", "/products", fmt.Sprintf(`{"brand_id":%d,"name":"Inventory Coat","description":"Synthetic fixture","price_kopecks":25000,"category":"outerwear","materials":["cotton"]}`, brand.ID), 201))
	colorPath := fmt.Sprintf("/products/%d/colors", product.ID)
	color := pvmDecode[managedColorResponse](t, owner.call("POST", colorPath, `{"color":"Navy"}`, 201))
	productVariants := fmt.Sprintf("%s/%d/variants", colorPath, color.ID)
	low := pvmDecode[managedVariantResponse](t, owner.call("POST", productVariants, `{"size":"S","stock":5,"sku":"COAT-LOW"}`, 201))
	high := pvmDecode[managedVariantResponse](t, owner.call("POST", productVariants, `{"size":"M","stock":6,"sku":"COAT-HIGH"}`, 201))
	base := fmt.Sprintf("/workspace/brands/%d/inventory/variants", brand.ID)
	detail := fmt.Sprintf("%s/%d", base, low.ID)
	foreignDetail := fmt.Sprintf("%s/%d", base, foreignVariant.ID)
	bpath := fmt.Sprintf("/brands/%d", brand.ID)
	guest.call("GET", base, "", 401)
	other.call("GET", detail+"/movements", "", 404)
	owner.call("GET", foreignDetail, "", 404)
	owner.call("GET", foreignDetail+"/movements", "", 404)
	owner.call("POST", detail+"/adjustments", `{}`, 404)
	owner.call("POST", detail+"/reconcile", `{}`, 404)

	owner.call("POST", bpath+"/invitations", `{"username":"inventory_staff","grants":["support"]}`, 201)
	staff.call("GET", base, "", 404)
	staff.call("POST", bpath+"/invitations/accept", `{}`, 200)
	staff.call("PATCH", fmt.Sprintf("%s/%d", productVariants, low.ID), `{"stock":9}`, 403)
	got := staff.call("GET", detail, "", 200)
	if got.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("inventory response must not be cached")
	}
	for _, want := range []string{`"on_hand":null`, `"held":null`, `"allocated":null`, `"version":null`} {
		if !strings.Contains(got.Body.String(), want) {
			t.Fatal("missing explicit unknown quantity", want)
		}
	}
	item := pvmDecode[usecase.InventoryVariant](t, got)
	if item.Available != 5 || !item.LowStock || item.Reconciliation != "unreconciled" {
		t.Fatal(item)
	}
	history := pvmDecode[usecase.InventoryPage[usecase.InventoryMovement]](t, staff.call("GET", detail+"/movements", "", 200))
	if history.Items == nil || len(history.Items) != 0 {
		t.Fatal(history)
	}
	if _, err := db.Exec(`INSERT INTO inventory_balances
	 (brand_id,product_id,color_id,variant_id,on_hand,held,allocated,version) VALUES($1,$2,$3,$4,20,0,0,1)`,
		brand.ID, product.ID, color.ID, low.ID); err != nil {
		t.Fatal(err)
	}
	const source = "efab0240-0000-4000-8000-000000000003"
	if _, err := db.Exec(`INSERT INTO inventory_movements
	 (brand_id,variant_id,kind,on_hand_delta,held_delta,allocated_delta,actor_user_id,reason_code,source_key)
	 VALUES($1,$2,'initial_count',20,0,0,$3,'physical_count',$4)`, brand.ID, low.ID, ownerID, source); err != nil {
		t.Fatal(err)
	}
	movement := staff.call("GET", detail+"/movements", "", 200)
	for _, forbidden := range []string{source, "actor_user_id", "order_id", "payment_id", "provider", "email"} {
		if strings.Contains(movement.Body.String(), forbidden) {
			t.Fatal("private movement field exposed")
		}
	}
	gotMovement := pvmDecode[usecase.InventoryPage[usecase.InventoryMovement]](t, movement)
	if len(gotMovement.Items) != 1 || gotMovement.Items[0].Reason != "physical_count" {
		t.Fatal(gotMovement)
	}
	filters := func(path string) usecase.InventoryPage[usecase.InventoryVariant] {
		return pvmDecode[usecase.InventoryPage[usecase.InventoryVariant]](t, staff.call("GET", base+path, "", 200))
	}
	first := filters("?limit=1")
	if len(first.Items) != 1 || first.Items[0].ID != low.ID || first.NextCursor == "" {
		t.Fatal(first)
	}
	second := filters("?limit=1&cursor=" + first.NextCursor)
	if len(second.Items) != 1 || second.Items[0].ID != high.ID || second.NextCursor != "" {
		t.Fatal(second)
	}
	if page := filters("?q=inventory+coat&low_stock=true&reconciliation=unreconciled"); len(page.Items) != 1 || page.Items[0].ID != low.ID {
		t.Fatal(page)
	}
	if page := filters("?q=coat-high"); len(page.Items) != 1 || page.Items[0].ID != high.ID {
		t.Fatal(page)
	}
	for _, filter := range []string{"?reconciliation=active", "?q=FOREIGN-1"} {
		if page := filters(filter); page.Items == nil || len(page.Items) != 0 {
			t.Fatal(page)
		}
	}
	for _, bad := range []string{"?limit=51", "?low_stock=yes", "?reconciliation=unknown", "?q=a&q=b", "?q=%00"} {
		staff.call("GET", base+bad, "", 400)
	}
	staff.call("GET", detail+"/movements?cursor="+first.NextCursor, "", 400)
	other.call("GET", fmt.Sprintf("/workspace/brands/%d/inventory/variants?cursor=%s", foreign.ID, first.NextCursor), "", 400)

	rolePath := fmt.Sprintf("%s/members/%d", bpath, staffID)
	owner.call("PUT", rolePath+"/grants", `{"grants":["editor"]}`, 204)
	staff.call("GET", base, "", 200)
	owner.call("PUT", rolePath+"/grants", `{"grants":["editor","support"]}`, 204)
	staff.call("GET", detail+"/movements", "", 200)
	owner.call("DELETE", rolePath, "", 204)
	staff.call("GET", base, "", 404)
	staff.call("GET", detail, "", 404)
	staff.call("GET", detail+"/movements", "", 404)
	ownerPerms := usecase.BrandPermissions("owner", nil)
	editorPerms := usecase.BrandPermissions("editor", []string{"editor", "support"})
	if !slices.Contains(ownerPerms, "inventory.reconcile") || slices.Contains(editorPerms, "inventory.reconcile") {
		t.Fatal("initial reconciliation approval must be owner-only")
	}
}
