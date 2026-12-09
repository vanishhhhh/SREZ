package handler

import (
	"fmt"
	"strings"
	"testing"
)

func TestPostgresHTTPFulfillmentPrivacy(t *testing.T) {
	h, db := newPVMHTTP(t)
	owner, uid := pvmAccount(t, h, "shipment_http_owner")
	other, _ := pvmAccount(t, h, "shipment_http_other")
	brand := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Shipment QA","slug":"shipment-qa"}`, 201))
	var order, bo int64
	if err := db.Get(&order, `WITH moment AS (SELECT clock_timestamp() AS t)
 INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before,payment_sandbox)
 SELECT $1,'unpaid',100,t,t+interval '15 minutes',true FROM moment RETURNING id`, uid); err != nil {
		t.Fatal(err)
	}
	if err := db.Get(&bo, "INSERT INTO brand_orders(order_id,brand_id,created_at) VALUES($1,$2,clock_timestamp()) RETURNING id", order, brand.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO order_items(order_id, product_variant_id, product_id, brand_id,
 product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 VALUES($1,1,1,$2,'Synthetic item','Black','M',1,100,100)`, order, brand.ID); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/workspace/brands/%d/orders/%d", brand.ID, bo)
	result := owner.call("GET", path+"/fulfillment", "", 200)
	if !strings.Contains(result.Body.String(), `"actions":[]`) || strings.Contains(result.Body.String(), "provider_id") {
		t.Fatal("unexpected demo fulfillment contract")
	}
	other.call("GET", path+"/fulfillment", "", 404)
	owner.call("POST", path+"/fulfillment/transitions", `{"action":"handover","expected_version":0,"attested":true,"evidence":"forged"}`, 400)
	other.call("GET", path+"/recipient", "", 404)
	result = owner.call("GET", path+"/recipient", "", 409)
	if result.Header().Get("Cache-Control") != "no-store" || strings.Contains(result.Body.String(), "recipient_name") {
		t.Fatal("recipient privacy guard missing")
	}
}
