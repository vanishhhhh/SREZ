package handler

import (
	"fmt"
	"strconv"
	"testing"
	"time"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresHTTPPromocodeCommerceMultiBrand(t *testing.T) {
	h, db := newPVMHTTP(t)
	var database string
	if err := db.Get(&database, "SELECT current_database()"); err != nil {
		t.Fatal(err)
	}
	if database != "srez_payments_sandbox" {
		t.Skip("requires disposable srez_payments_sandbox")
	}
	paymentOrders := postgresql.NewSandboxOrders(db)
	paymentOrders.EnablePromoSandbox()
	orders := usecase.NewOrders(paymentOrders)
	orders.ConfigureCommerce([]byte("disposable-commerce-http-quote-key"))
	h.SetOrders(orders)
	h.SetShopping(usecase.NewShopping(postgresql.NewShopping(db)))

	buyer, _ := pvmAccount(t, h, "promo_commerce_http_buyer")
	foreign, _ := pvmAccount(t, h, "promo_commerce_http_foreign")
	type shopFixture struct {
		owner                    pvmHTTPClient
		brand, variant, campaign int64
		code                     string
	}
	shop := func(index int, discount int64, code string) shopFixture {
		t.Helper()
		owner, uid := pvmAccount(t, h, fmt.Sprintf("promo_http_seller_%d", index))
		ctx := t.Context()
		brand, err := h.management.CreateBrand(ctx, uid, fmt.Sprintf("Commerce brand %d", index), fmt.Sprintf("commerce-brand-%d", index))
		if err != nil {
			t.Fatal(err)
		}
		desc, logo := "Commerce fixture", "https://example.com/logo.png"
		if _, err = h.management.ChangeBrand(ctx, uid, brand.ID(), usecase.BrandPatch{Description: &desc, LogoURL: &logo}, "patch"); err != nil {
			t.Fatal(err)
		}
		if _, err = h.management.ChangeBrand(ctx, uid, brand.ID(), usecase.BrandPatch{}, "publish"); err != nil {
			t.Fatal(err)
		}
		draft, err := entities.NewProduct(brand.ID(), "Commerce product", "Public fixture", 10000, entities.CategoryHoodie, []string{"cotton"}, time.Now().UTC())
		if err != nil {
			t.Fatal(err)
		}
		product, err := h.management.CreateProduct(ctx, uid, *draft)
		if err != nil {
			t.Fatal(err)
		}
		color, err := h.management.CreateColor(ctx, uid, product.ID(), "Black")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = h.management.CreateImage(ctx, uid, product.ID(), color.ID(), "https://example.com/item.png", nil); err != nil {
			t.Fatal(err)
		}
		variant, err := h.management.CreateVariant(ctx, uid, product.ID(), color.ID(), "M", 10, "")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = h.management.ChangeProduct(ctx, uid, product.ID(), usecase.ProductPatch{}, "publish"); err != nil {
			t.Fatal(err)
		}
		request := fmt.Sprintf(`{"code":%q,"name":"Commerce campaign","terms":{"kind":"fixed","fixed_kopecks":%q,"scope":"all_products","starts_at":"2020-01-01T00:00:00Z","ends_at":"2050-01-01T00:00:00Z"}}`, code, strconv.FormatInt(discount, 10))
		path := fmt.Sprintf("/workspace/brands/%d/promocodes", brand.ID())
		campaign := promoCall(t, owner, "POST", path, request, fmt.Sprintf("commerce-http-campaign-%d", index), "", 201)
		dto := pvmDecode[promoResponse](t, campaign)
		promoCall(t, owner, "PUT", fmt.Sprintf("%s/%d/activation", path, dto.ID), `{"enabled":true}`, "", campaign.Header().Get("ETag"), 200)
		return shopFixture{owner, brand.ID(), variant.ID(), dto.ID, code}
	}
	a := shop(1, 10000, "FIRST-SHOP")
	b := shop(2, 2000, "SECOND-SHOP")
	buyer.call("POST", "/v2/cart/items", fmt.Sprintf(`{"product_variant_id":%d,"quantity":1}`, a.variant), 200)
	quote := pvmDecode[map[string]any](t, buyer.call("PUT", "/v2/cart/promocodes", `{"code":"first-shop"}`, 200))
	if quote["net_kopecks"] != "0" || quote["block"] != "payment_amount_out_of_range" {
		t.Fatal("zero payable was not blocked", quote)
	}
	promoCall(t, buyer, "POST", "/v2/orders", fmt.Sprintf(`{"quote_token":%q}`, quote["quote_token"]), "blocked-zero-checkout", "", 409)
	campaignPath := fmt.Sprintf("/workspace/brands/%d/promocodes", a.brand)
	alt := promoCall(t, a.owner, "POST", campaignPath, `{"code":"ALT-SHOP","name":"Replacement",
	  "terms":{"kind":"fixed","fixed_kopecks":"500","scope":"all_products","starts_at":"2020-01-01T00:00:00Z","ends_at":"2050-01-01T00:00:00Z"}}`,
		"commerce-http-replacement-key", "", 201)
	altID := pvmDecode[promoResponse](t, alt).ID
	promoCall(t, a.owner, "PUT", fmt.Sprintf("%s/%d/activation", campaignPath, altID), `{"enabled":true}`, "", alt.Header().Get("ETag"), 200)
	buyer.call("PUT", "/v2/cart/promocodes", `{"code":"ALT-SHOP"}`, 409)
	sameQuote := pvmDecode[map[string]any](t, buyer.call("GET", "/v2/cart", "", 200))
	if sameQuote["net_kopecks"] != "0" {
		t.Fatal("unconfirmed replacement changed pricing", sameQuote)
	}
	altQuote := pvmDecode[map[string]any](t, buyer.call("PUT", "/v2/cart/promocodes", fmt.Sprintf(`{"code":"ALT-SHOP","replace_promocode_id":%d}`, a.campaign), 200))
	if altQuote["net_kopecks"] != "9500" {
		t.Fatal("confirmed replacement was not applied", altQuote)
	}
	buyer.call("PUT", "/v2/cart/promocodes", fmt.Sprintf(`{"code":"FIRST-SHOP","replace_promocode_id":%d}`, altID), 200)
	buyer.call("POST", "/v2/cart/items", fmt.Sprintf(`{"product_variant_id":%d,"quantity":1}`, b.variant), 200)
	quote = pvmDecode[map[string]any](t, buyer.call("PUT", "/v2/cart/promocodes", `{"code":"second-shop"}`, 200))
	if quote["discount_kopecks"] != "12000" || quote["net_kopecks"] != "8000" {
		t.Fatal("promos crossed brand bounds", quote)
	}
	buyer.call("GET", "/cart", "", 409)
	buyer.call("POST", "/orders", "{}", 409)
	body := fmt.Sprintf(`{"quote_token":%q}`, quote["quote_token"])
	response := promoCall(t, buyer, "POST", "/v2/orders", body, "multi-brand-request-01", "", 201)
	dto := pvmDecode[map[string]any](t, response)
	if dto["net_kopecks"] != "8000" || dto["gross_kopecks"] != "20000" {
		t.Fatal("bad order DTO", dto)
	}
	id := int64(dto["id"].(float64))
	replay := pvmDecode[map[string]any](t, promoCall(t, buyer, "POST", "/v2/orders", body, "multi-brand-request-01", "", 201))
	if replay["id"] != dto["id"] {
		t.Fatal("checkout replay identity mismatch")
	}
	buyer.call("GET", fmt.Sprintf("/orders/%d", id), "", 409)
	buyer.call("POST", fmt.Sprintf("/orders/%d/cancel", id), "{}", 409)
	foreign.call("GET", fmt.Sprintf("/v2/orders/%d", id), "", 404)
	for _, fx := range []shopFixture{a, b} {
		path := fmt.Sprintf("/workspace/brands/%d/orders", fx.brand)
		fx.owner.call("GET", path, "", 409)
		result := pvmDecode[struct{ Orders []map[string]any }](t, fx.owner.call("GET", "/v2"+path, "", 200))
		if len(result.Orders) != 1 || result.Orders[0]["promo_code"] != fx.code {
			t.Fatal("brand promo snapshot mismatch", result)
		}
		foreign.call("GET", "/v2"+path, "", 404)
	}
	buyer.call("POST", fmt.Sprintf("/v2/orders/%d/cancel", id), "{}", 200)
	var released int
	if err := db.Get(&released, "SELECT count(*) FROM order_promocode_redemptions WHERE order_id=$1 AND state='released'", id); err != nil || released != 2 {
		t.Fatalf("cancel failed to release both promotions: %d %v", released, err)
	}
}
