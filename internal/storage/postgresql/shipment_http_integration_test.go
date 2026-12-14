package postgresql_test

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"srez/internal/config"
	"srez/internal/entities"
	"srez/internal/handler"
	"srez/internal/security"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresFulfillmentRecipientHTTPExpiryAndRevocation(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := postgresql.SyntheticFulfillmentTestContext(t.Context())
	enableSyntheticInventory(t, f, f.variant)
	order, bo := checkoutFulfillment(t, f, f.variant)
	approveSyntheticPayment(t, f, order)
	pvmCheck(t, applyShipmentCommand(t, f, bo, fulfillmentCommand(f, bo, 0, 1, entities.FulfillmentApprove), ctx))
	users := usecase.NewUsers(postgresql.NewUsers(f.db))
	staff := managedUser(t, users, "fulfillment_support")
	exec(t, f.db, `INSERT INTO brand_memberships(user_id,brand_id,role,status,joined_at,created_at,updated_at)
 VALUES($1,$2,'staff','active',now(),now(),now())`, staff, f.brand)
	exec(t, f.db, "INSERT INTO brand_membership_grants(user_id,brand_id,grant_name) VALUES($1,$2,'support')", staff, f.brand)
	sid := security.Random()
	exec(t, f.db, "INSERT INTO auth_sessions(id,user_id,created_at,expires_at,last_used_at) VALUES($1,$2,now(),now()+interval '1 hour',now())", sid, staff)
	tokens, err := security.NewTokens(security.Digest(security.Random()), security.Digest(security.Random()), "qa", "api")
	pvmCheck(t, err)
	token, err := tokens.Issue(staff, sid)
	pvmCheck(t, err)
	h := handler.NewWithUsers(users)
	h.SetManagement(f.m)
	pvmCheck(t, h.EnableAuth(usecase.NewAuth(postgresql.NewAuth(f.db), security.NewPasswords(2), tokens), tokens, config.Auth{}))
	base := fmt.Sprintf("/workspace/brands/%d/orders/%d", f.brand, bo)
	call := func(synthetic bool, method, route, body, key string, want int) string {
		t.Helper()
		req := httptest.NewRequest(method, base+route, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		if synthetic {
			req = req.WithContext(ctx)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != want || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: status=%d want=%d cache=%q", method, route, rec.Code, want, rec.Header().Get("Cache-Control"))
		}
		return rec.Body.String()
	}
	call(true, "GET", "/recipient", "", "", 403)
	exec(t, f.db, `INSERT INTO fulfillment_recipient_audit(brand_order_id,actor_user_id,fulfillment_version,event,source_key,created_at)
 VALUES($1,$2,1,'authorized','24400000-0000-4000-8000-000000000001',now()-interval '11 minutes')`, bo, staff)
	call(true, "GET", "/recipient", "", "", 403)
	const body = `{"expected_version":1,"confirmed":true}`
	call(true, "POST", "/recipient-access", body, "24400000-0000-4000-8000-000000000001", 403)
	const key = "24400000-0000-4000-8000-000000000002"
	call(true, "POST", "/recipient-access", body, key, 200)
	call(true, "POST", "/recipient-access", body, key, 200)
	if detail := call(true, "GET", "/recipient", "", "", 200); !strings.Contains(detail, `"phone":`) || strings.Contains(detail, "comment") {
		t.Fatal("incorrect recipient response fields")
	}
	if count(t, f.db, "fulfillment_recipient_audit") != 3 {
		t.Fatal("duplicate or missing audit entry")
	}
	call(false, "GET", "/recipient", "", "", 409)
	exec(t, f.db, "DELETE FROM brand_membership_grants WHERE user_id=$1 AND brand_id=$2", staff, f.brand)
	exec(t, f.db, "INSERT INTO brand_membership_grants(user_id,brand_id,grant_name) VALUES($1,$2,'editor')", staff, f.brand)
	call(true, "GET", "/recipient", "", "", 403)
	exec(t, f.db, "UPDATE brand_memberships SET status='revoked',updated_at=now() WHERE user_id=$1 AND brand_id=$2", staff, f.brand)
	call(true, "GET", "/recipient", "", "", 404)
}

func TestPostgresFulfillmentUpgradeFrom031(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "032_")
	f := seedPVMFixture(t, db, true)
	// Seed using the 031 schema. The current checkout requires the 040 ledger.
	item := seedInventoryOrderItem(t, f, true)
	var order, bo int64
	pvmCheck(t, db.Get(&order, "SELECT order_id FROM order_items WHERE id=$1", item))
	pvmCheck(t, db.Get(&bo, "SELECT id FROM brand_orders WHERE order_id=$1 AND brand_id=$2", order, f.brand))
	exec(t, db, `INSERT INTO order_reservations(order_id,product_variant_id,quantity,reserved_at)
	 SELECT id,$2,1,created_at FROM orders WHERE id=$1`, order, f.variant)
	exec(t, db, "UPDATE product_variants SET stock=stock-1 WHERE id=$1", f.variant)
	exec(t, db, `INSERT INTO order_delivery_snapshots(order_id,region,city,street,no_street,house,building,structure,apartment,postal_code,recipient_name,phone,comment)
	 VALUES($1,'','Тестовый город','',true,'1','','','','123456','Тестовый получатель','+70000000000','')`, order)
	var before int64
	pvmCheck(t, db.Get(&before, "SELECT count(*) FROM order_delivery_snapshots WHERE order_id=$1", order))
	if before != 1 || count(t, db, "schema_migrations") != 33 {
		t.Fatal("expected populated migration 031 fixture")
	}
	migrate(t, db)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	var preserved int64
	pvmCheck(t, db.Get(&preserved, `SELECT count(*) FROM brand_orders bo
 JOIN order_delivery_snapshots d ON d.order_id=bo.order_id
 JOIN order_reservations r ON r.order_id=bo.order_id
 WHERE bo.id=$1 AND bo.order_id=$2 AND bo.brand_id=$3 AND r.product_variant_id=$4`, bo, order, f.brand, f.variant))
	if preserved != 1 || count(t, db, "brand_shipments") != 0 || count(t, db, "fulfillment_operator_evidence") != 0 {
		t.Fatal("order and inventory history changed during upgrade")
	}
}
