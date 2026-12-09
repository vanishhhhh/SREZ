package handler

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"srez/internal/devseed"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"testing"
)

func TestPostgresHTTPCheckoutAndHistory(t *testing.T) {
	h, db := newPVMHTTP(t)
	h.SetShopping(usecase.NewShopping(postgresql.NewShopping(db)))
	h.SetOrders(usecase.NewOrders(postgresql.NewOrders(db)))
	buyer, _ := pvmAccount(t, h, "checkout_buyer")
	other, _ := pvmAccount(t, h, "checkout_other")
	if err := devseed.Apply(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	if list := pvmDecode[[]orderResponse](t, buyer.call("GET", "/orders", "", 200)); len(list) != 0 {
		t.Fatal(list)
	}
	buyer.call("POST", "/orders", `{}`, 409)
	products := pvmDecode[[]productCardResponse](t, buyer.call("GET", "/products", "", 200))
	for _, p := range products {
		detail, err := postgresql.NewProducts(db).GetPublic(context.Background(), p.ID)
		if err != nil {
			t.Fatal(err)
		}
		buyer.call("POST", "/cart/items", fmt.Sprintf(`{"product_variant_id":%d,"quantity":1}`, detail.Publication.Variants[0].ID()), 200)
	}
	cart := pvmDecode[cartResponse](t, buyer.call("GET", "/cart", "", 200))
	w := buyer.call("POST", "/orders", `{}`, 201)
	order := pvmDecode[orderResponse](t, w)
	if order.Status != "unpaid" || len(order.Items) != 2 || order.TotalKopecks != cart.TotalKopecks || order.Items[0].BrandID == order.Items[1].BrandID || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(order)
	}
	path := fmt.Sprintf("/orders/%d", order.ID)
	got := pvmDecode[orderResponse](t, buyer.call("GET", path, "", 200))
	list := pvmDecode[[]orderResponse](t, buyer.call("GET", "/orders", "", 200))
	if !reflect.DeepEqual(order, got) || len(list) != 1 || !reflect.DeepEqual(order, list[0]) {
		t.Fatal("history differs")
	}
	other.call("GET", path, "", 404)
	if list := pvmDecode[[]orderResponse](t, other.call("GET", "/orders", "", 200)); len(list) != 0 {
		t.Fatal("cross-user history")
	}
	buyer.call("GET", "/orders/0", "", 400)
	buyer.call("GET", "/orders/9223372036854775808", "", 400)
	buyer.call("POST", "/orders", `{}`, 409)
	cart = pvmDecode[cartResponse](t, buyer.call("GET", "/cart", "", 200))
	if len(cart.Items) != 0 || cart.TotalKopecks != 0 {
		t.Fatal(cart)
	}
}

func TestPostgresCheckoutDeliveryModesAndPrivacy(t *testing.T) {
	h, db := newPVMHTTP(t)
	h.SetShopping(usecase.NewShopping(postgresql.NewShopping(db)))
	makeOrders := func(strict bool) {
		orders := usecase.NewOrders(postgresql.NewOrders(db))
		if strict {
			orders.RequireDelivery()
		}
		h.SetOrders(orders)
	}
	makeOrders(false)
	buyer, uid := pvmAccount(t, h, "delivery_buyer")
	if err := devseed.Apply(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	var variant, brand int64
	if err := db.QueryRow("SELECT v.id,p.brand_id FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id JOIN products p ON p.id=c.product_id WHERE v.stock>=2 ORDER BY v.id LIMIT 1").Scan(&variant, &brand); err != nil {
		t.Fatal(err)
	}
	add := func() {
		buyer.call("POST", "/cart/items", fmt.Sprintf(`{"product_variant_id":%d,"quantity":1}`, variant), 200)
	}
	add()
	for _, body := range []string{`null`, `[]`, `true`, `"address"`, `{"delivery":null}`, `{"delivery":{}}`, `{"delivery":null,"delivery":{}}`, `{"delivery":{"city":"Тест","house":"3","no_street":true,"postal_code":"123456","recipient_name":"Тест Покупатель","phone":"+70000000000","apartment":null}}`} {
		buyer.call("POST", "/orders", body, 400)
	}
	buyer.call("POST", "/orders", `{}`, 201)
	makeOrders(true)
	add()
	buyer.call("POST", "/orders", `{}`, 400)
	address := `{"delivery":{"region":"Тестовый край","city":"Тестовое село","no_street":true,"house":"3","postal_code":"123456","recipient_name":"Тест Покупатель","phone":"+7 (000) 000-00-00","comment":"Синтетический комментарий"}}`
	if _, err := db.Exec(`ALTER TABLE order_delivery_snapshots ADD CONSTRAINT test_reject_snapshot CHECK (house<>'3')`); err != nil {
		t.Fatal(err)
	}
	var before int64
	if err := db.Get(&before, "SELECT stock FROM product_variants WHERE id=$1", variant); err != nil {
		t.Fatal(err)
	}
	buyer.call("POST", "/orders", address, 500)
	var stock, orders, brandOrders, reservations int64
	if err := db.QueryRow(`SELECT (SELECT stock FROM product_variants WHERE id=$1),
 (SELECT count(*) FROM orders),(SELECT count(*) FROM brand_orders),(SELECT count(*) FROM order_reservations)`, variant).Scan(&stock, &orders, &brandOrders, &reservations); err != nil {
		t.Fatal(err)
	}
	if stock != before || orders != 1 || brandOrders != 1 || reservations != 1 {
		t.Fatal("failed snapshot changed order or inventory", stock, orders, brandOrders, reservations)
	}
	if _, err := db.Exec("ALTER TABLE order_delivery_snapshots DROP CONSTRAINT test_reject_snapshot"); err != nil {
		t.Fatal(err)
	}
	response := buyer.call("POST", "/orders", address, 201)
	order := pvmDecode[orderResponse](t, response)
	var persisted int
	if err := db.Get(&persisted, `SELECT count(*) FROM order_delivery_snapshots WHERE order_id=$1 AND city='Тестовое село' AND street='' AND no_street AND phone='+70000000000'`, order.ID); err != nil || persisted != 1 {
		t.Fatal(persisted, err)
	}
	if _, err := db.Exec(`INSERT INTO brand_memberships (user_id,brand_id,role,status,joined_at,created_at,updated_at) VALUES($1,$2,'owner','active',now(),now(),now())`, uid, brand); err != nil {
		t.Fatal(err)
	}
	var bo int64
	if err := db.Get(&bo, "SELECT id FROM brand_orders WHERE order_id=$1 AND brand_id=$2", order.ID, brand); err != nil {
		t.Fatal(err)
	}
	for _, result := range []string{
		response.Body.String(),
		buyer.call("GET", fmt.Sprintf("/orders/%d", order.ID), "", 200).Body.String(),
		buyer.call("GET", fmt.Sprintf("/workspace/brands/%d/orders", brand), "", 200).Body.String(),
		buyer.call("GET", fmt.Sprintf("/workspace/brands/%d/orders/%d", brand, bo), "", 200).Body.String(),
	} {
		for _, forbidden := range []string{"Тестовое село", "Тест Покупатель", "70000000000", "123456", "Синтетический комментарий", "recipient_name", "postal_code"} {
			if strings.Contains(result, forbidden) {
				t.Fatal("response contains a delivery field")
			}
		}
	}
}
