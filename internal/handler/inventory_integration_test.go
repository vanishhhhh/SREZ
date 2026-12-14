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

	groups := strings.TrimSuffix(base, "variants") + "groups"
	sizes := fmt.Sprintf("%s/%d/sizes", groups, color.ID)
	guest.call("GET", groups, "", 401)
	other.call("GET", groups, "", 404)
	readGroups := func(path string) usecase.InventoryGroupPage {
		return pvmDecode[usecase.InventoryGroupPage](t, staff.call("GET", path, "", 200))
	}
	if len(readGroups(fmt.Sprintf("%s/%d/sizes", groups, foreignColor.ID)).Items) != 0 {
		t.Fatal("foreign sizes")
	}
	if _, err := db.Exec(`WITH colors AS (
 INSERT INTO product_colors(product_id,color,color_key)
 SELECT $1,'Shade'||n,'shade'||n FROM generate_series(1,1000)n RETURNING id)
 INSERT INTO product_variants(product_color_id,size,size_key,stock)
 SELECT id,'XL','xl',12 FROM colors`, product.ID); err != nil {
		t.Fatal(err)
	}
	start := readGroups(groups + "?limit=1")
	if len(start.Items) != 1 || start.NextCursor == "" || start.Filtered {
		t.Fatal(start)
	}
	g := start.Items[0]
	if g.ColorID != color.ID || g.ProductID != product.ID || g.Count != 2 || g.Available != "11" || !g.Low || g.Active != 0 || g.Sizes != nil {
		t.Fatal(g)
	}
	filtered := readGroups(groups + "?q=coat-low&low_stock=true&reconciliation=unreconciled")
	if !filtered.Filtered || len(filtered.Items) != 1 || filtered.Items[0].Count != 1 || filtered.Items[0].Available != "5" {
		t.Fatal(filtered)
	}
	if len(readGroups(groups+"?reconciliation=active").Items) != 0 {
		t.Fatal("unexpected active")
	}
	one := readGroups(sizes + "?limit=1")
	if one.Items[0].Revision != g.Revision || one.NextCursor == "" || len(one.Items[0].Sizes) != 1 || one.Items[0].Sizes[0].ID != low.ID || one.Items[0].Sizes[0].OnHand != nil {
		t.Fatal(one)
	}
	owner.call("PATCH", fmt.Sprintf("%s/%d", colorPath, color.ID), `{"color":"Graphite"}`, 200)
	next := readGroups(groups + "?limit=20&cursor=" + start.NextCursor)
	if len(next.Items) != 20 || next.Previous == "" || next.NextCursor == "" {
		t.Fatal(next)
	}
	last := color.ID
	for _, row := range next.Items {
		if row.ColorID <= last || row.Count != 1 || row.Available != "12" {
			t.Fatal(row)
		}
		last = row.ColorID
	}
	previous := readGroups(groups + "?cursor=" + next.Previous)
	if len(previous.Items) != 1 || previous.Items[0].ColorID != color.ID || previous.Items[0].Color != "Graphite" || previous.Items[0].Revision == g.Revision {
		t.Fatal(previous)
	}
	two := readGroups(sizes + "?limit=1&cursor=" + one.NextCursor)
	if two.Items[0].Revision == g.Revision || two.NextCursor != "" || len(two.Items[0].Sizes) != 1 || two.Items[0].Sizes[0].SKU != "COAT-HIGH" {
		t.Fatal(two)
	}
	other.call("GET", fmt.Sprintf("/workspace/brands/%d/inventory/groups?cursor=%s", foreign.ID, start.NextCursor), "", 400)
	staff.call("GET", sizes+"?cursor="+start.NextCursor, "", 400)
	staff.call("GET", groups+"?limit=51", "", 400)
	owner.call("DELETE", fmt.Sprintf("%s/%d", productVariants, high.ID), "", 204)
	if changed := readGroups(sizes + "?limit=1&cursor=" + one.NextCursor); len(changed.Items) != 0 || changed.NextCursor != "" {
		t.Fatal(changed)
	}
	rolePath := fmt.Sprintf("%s/members/%d", bpath, staffID)
	owner.call("PUT", rolePath+"/grants", `{"grants":["editor"]}`, 204)
	staff.call("GET", base, "", 200)
	owner.call("PUT", rolePath+"/grants", `{"grants":["editor","support"]}`, 204)
	staff.call("GET", detail+"/movements", "", 200)
	owner.call("DELETE", rolePath, "", 204)
	staff.call("GET", groups, "", 404)
	staff.call("GET", sizes, "", 404)
	staff.call("GET", base, "", 404)
	staff.call("GET", detail, "", 404)
	staff.call("GET", detail+"/movements", "", 404)
	ownerPerms := usecase.BrandPermissions("owner", nil)
	editorPerms := usecase.BrandPermissions("editor", []string{"editor", "support"})
	if !slices.Contains(ownerPerms, "inventory.reconcile") || slices.Contains(editorPerms, "inventory.reconcile") {
		t.Fatal("initial reconciliation approval must be owner-only")
	}
}
