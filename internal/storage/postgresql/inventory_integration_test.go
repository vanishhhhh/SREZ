package postgresql_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/lib/pq"
	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresInventoryUpgradePreservesLegacyAvailableAndReservations(t *testing.T) {
	db := testDB(t)
	exec(t, db, `CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
	files, err := os.ReadDir(migrationsDir)
	pvmCheck(t, err)
	for _, entry := range files {
		name := entry.Name()
		if !strings.HasSuffix(name, ".sql") || name >= "024_" {
			continue
		}
		body, err := os.ReadFile(migrationsDir + "/" + name)
		pvmCheck(t, err)
		exec(t, db, string(body))
		exec(t, db, "INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)", name, fmt.Sprintf("%x", sha256.Sum256(body)))
	}
	f := seedPVMFixture(t, db, true)
	ctx := t.Context()
	orders := usecase.NewOrders(postgresql.NewOrders(db))
	// This fixture represents a checkout written by a pre-inventory binary.
	// Current checkout requires the complete migration chain before startup.
	var orderID int64
	pvmCheck(t, db.Get(&orderID, `
 WITH instant AS (SELECT clock_timestamp() AS t)
 INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before)
 SELECT $1,'unpaid',100,t,t+interval '15 minutes' FROM instant RETURNING id`, f.owner))
	exec(t, db, "INSERT INTO brand_orders(order_id,brand_id,created_at) SELECT id,$2,created_at FROM orders WHERE id=$1", orderID, f.brand)
	exec(t, db, `INSERT INTO order_items(order_id,product_variant_id,product_id,brand_id,product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 VALUES($1,$2,$3,$4,'Historical','Black','One Size',1,100,100)`, orderID, f.variant, f.product, f.brand)
	exec(t, db, "INSERT INTO order_reservations(order_id,product_variant_id,quantity,reserved_at) SELECT id,$2,1,created_at FROM orders WHERE id=$1", orderID, f.variant)
	exec(t, db, "UPDATE product_variants SET stock=stock-1 WHERE id=$1", f.variant)
	auditStock(t, f, 0)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	item, err := f.m.InventoryVariant(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if item.Available != 0 || item.Reconciliation != "unreconciled" || item.OnHand != nil || item.Held != nil ||
		item.Allocated != nil || item.Version != nil || !item.LowStock || count(t, db, "inventory_balances") != 0 {
		t.Fatal(item)
	}
	if err = f.m.DeleteVariant(ctx, f.owner, f.product, f.color, f.variant); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("open legacy reservation did not block deletion", err)
	}
	_, err = orders.Cancel(ctx, f.owner, orderID)
	pvmCheck(t, err)
	item, err = f.m.InventoryVariant(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if item.Available != 1 || item.OnHand != nil || count(t, db, "inventory_balances") != 0 {
		t.Fatal(item)
	}
}

func TestPostgresInventoryConstraintsAndHistory(t *testing.T) {
	f := newPVMFixture(t, false)
	db, ctx := f.db, t.Context()
	other, err := f.m.CreateBrand(ctx, f.owner, "Another brand", "inventory-other")
	pvmCheck(t, err)
	reject := func(code string, query string, args ...any) {
		t.Helper()
		_, err := db.Exec(query, args...)
		var pg *pq.Error
		if !errors.As(err, &pg) || string(pg.Code) != code {
			t.Fatalf("want PostgreSQL %s, got %v", code, err)
		}
	}
	const insert = `INSERT INTO inventory_balances
	 (brand_id,product_id,color_id,variant_id,on_hand,held,allocated,version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`
	reject("23503", insert, other.ID(), f.product, f.color, f.variant, 10, 2, 3, 1)
	reject("23503", insert, f.brand, f.product, f.color+8000, f.variant, 10, 2, 3, 1)
	reject("23503", insert, f.brand, f.product, f.color, f.variant+8000, 10, 2, 3, 1)
	reject("23514", insert, f.brand, f.product, f.color, f.variant, -1, 0, 0, 1)
	reject("23514", insert, f.brand, f.product, f.color, f.variant, 10, -1, 0, 1)
	reject("23514", insert, f.brand, f.product, f.color, f.variant, 10, 2, -1, 1)
	reject("23514", insert, f.brand, f.product, f.color, f.variant, 10, 2, 9, 1)
	reject("23514", insert, f.brand, f.product, f.color, f.variant, 10, 2, 3, 0)
	exec(t, db, insert, f.brand, f.product, f.color, f.variant, 10, 2, 3, 1)
	var available int
	pvmCheck(t, db.Get(&available, "SELECT available FROM inventory_balances"))
	if available != 5 {
		t.Fatal(available)
	}
	reject("23514", "UPDATE inventory_balances SET activated_at=now()")
	reject("23514", "UPDATE inventory_balances SET on_hand=4")
	reject("23503", "UPDATE products SET brand_id=$1 WHERE id=$2", other.ID(), f.product)
	item, err := f.m.InventoryVariant(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if item.Available != 1 || item.OnHand != nil || item.Reconciliation != "unreconciled" {
		t.Fatal("inactive balance leaked", item)
	}
	const appendMovement = `INSERT INTO inventory_movements
	 (brand_id,variant_id,kind,on_hand_delta,held_delta,allocated_delta,actor_user_id,reason_code,source_key)
	 VALUES($1,$2,'initial_count',10,2,3,$3,'physical_count',$4)`
	const key = "efab0240-0000-4000-8000-000000000001"
	exec(t, db, appendMovement, f.brand, f.variant, f.owner, key)
	reject("23505", appendMovement, f.brand, f.variant, f.owner, key)
	reject("23503", appendMovement, other.ID(), f.variant, f.owner, key)
	exec(t, db, appendMovement, f.brand, f.variant, f.owner, "efab0240-0000-4000-8000-000000000002")
	reject("55000", "UPDATE inventory_movements SET reason_code='changed'")
	reject("55000", "DELETE FROM inventory_movements")
	reject("55000", "TRUNCATE inventory_movements")
	reject("23503", "DELETE FROM inventory_balances")
	if err = f.m.DeleteColor(ctx, f.owner, f.product, f.color); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("color deletion did not protect inventory history", err)
	}
	first, err := f.m.InventoryHistory(ctx, f.owner, f.brand, f.variant, 1, "")
	pvmCheck(t, err)
	last, err := f.m.InventoryHistory(ctx, f.owner, f.brand, f.variant, 1, first.NextCursor)
	pvmCheck(t, err)
	if len(first.Items) != 1 || first.NextCursor == "" || len(last.Items) != 1 || last.Items[0].ID >= first.Items[0].ID || last.NextCursor != "" ||
		last.Items[0].ActorKind != "operator" || last.Items[0].Reason != "physical_count" {
		t.Fatal(first, last)
	}
	if _, err = f.m.InventoryHistory(ctx, f.owner, other.ID(), f.variant, 1, ""); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("foreign history probe", err)
	}
	if _, err = f.m.InventoryVariant(ctx, f.owner, other.ID(), f.variant); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("foreign variant probe", err)
	}
}

func TestPostgresInventoryCatalogDeletionRacesCheckout(t *testing.T) {
	for _, resource := range []string{"variant", "color"} {
		for _, checkoutFirst := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s_checkout_first_%t", resource, checkoutFirst), func(t *testing.T) {
				f := newPVMFixture(t, true)
				ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
				defer cancel()
				// Keep every surviving color publishable after deleting the target.
				siblingColor := f.color
				if resource == "color" {
					_, err := f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "hide")
					pvmCheck(t, err)
					color, err := f.m.CreateColor(ctx, f.owner, f.product, "White")
					pvmCheck(t, err)
					siblingColor = color.ID()
					_, err = f.m.CreateImage(ctx, f.owner, f.product, siblingColor, "https://example.com/white.jpg", nil)
					pvmCheck(t, err)
				}
				sibling, err := f.m.CreateVariant(ctx, f.owner, f.product, siblingColor, "M", 3, "")
				pvmCheck(t, err)
				if resource == "color" {
					_, err = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "publish")
					pvmCheck(t, err)
				}
				shop := usecase.NewShopping(postgresql.NewShopping(f.db))
				cart, err := shop.ChangeCart(ctx, f.owner, f.variant, 1, true)
				pvmCheck(t, err)
				cartLineID := cart.Items[0].ID

				checkoutDB, checkoutPID := auditConnection(t, f.db)
				deletionDB, deletionPID := auditConnection(t, f.db)
				gate := newAuditGate()
				var orderRepo usecase.OrderRepository = postgresql.NewOrders(checkoutDB)
				var managementRepo usecase.ManagementRepository = postgresql.NewManagement(deletionDB)
				if checkoutFirst {
					orderRepo = auditOrderGate{OrderRepository: orderRepo, gate: gate}
				} else {
					managementRepo = auditManagementGate{ManagementRepository: managementRepo, gate: gate}
				}
				orders := usecase.NewOrders(orderRepo)
				management := usecase.NewManagement(managementRepo)
				checked := make(chan error, 1)
				deleted := make(chan error, 1)
				var order *entities.Order
				startCheckout := func() {
					go func() {
						var err error
						order, err = orders.Checkout(ctx, f.owner)
						checked <- err
					}()
				}
				startDeletion := func() {
					go func() {
						if resource == "color" {
							deleted <- management.DeleteColor(ctx, f.owner, f.product, f.color)
						} else {
							deleted <- management.DeleteVariant(ctx, f.owner, f.product, f.color, f.variant)
						}
					}()
				}
				if checkoutFirst {
					startCheckout()
				} else {
					startDeletion()
				}
				select {
				case <-gate.ready:
				case err := <-checked:
					t.Fatalf("checkout finished before the transaction gate: %v", err)
				case err := <-deleted:
					t.Fatalf("deletion finished before the transaction gate: %v", err)
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
				if checkoutFirst {
					startDeletion()
					auditWaitBlocked(t, ctx, f.db, checkoutPID, deletionPID)
				} else {
					startCheckout()
					auditWaitBlocked(t, ctx, f.db, deletionPID, checkoutPID)
				}
				close(gate.resume)
				checkoutErr, deletionErr := <-checked, <-deleted
				cart, err = shop.Cart(ctx, f.owner)
				pvmCheck(t, err)
				if checkoutFirst {
					pvmCheck(t, checkoutErr)
					if !errors.Is(deletionErr, usecase.ErrInventoryConflict) {
						t.Fatalf("checkout must protect the variant against %s deletion: %v", resource, deletionErr)
					}
					if order == nil || order.Status() != "unpaid" || len(cart.Items) != 0 ||
						count(t, f.db, "orders") != 1 || count(t, f.db, "order_items") != 1 {
						t.Fatal("checkout did not commit exactly one order")
					}
					var held int64
					pvmCheck(t, f.db.Get(&held, `SELECT quantity FROM order_reservations
 WHERE order_id=$1 AND product_variant_id=$2 AND released_at IS NULL AND consumed_at IS NULL`, order.ID(), f.variant))
					if held != 1 {
						t.Fatalf("expected one held unit, got %d", held)
					}
					auditStock(t, f, 0)
					orderService := usecase.NewOrders(postgresql.NewOrders(f.db))
					_, err = orderService.Cancel(ctx, f.owner, order.ID())
					pvmCheck(t, err)
					auditStock(t, f, 1)
				} else {
					pvmCheck(t, deletionErr)
					if !errors.Is(checkoutErr, usecase.ErrCartUnavailable) || order != nil ||
						count(t, f.db, "orders") != 0 || count(t, f.db, "order_items") != 0 ||
						count(t, f.db, "order_reservations") != 0 {
						t.Fatalf("checkout created an obligation against a deleted variant: %v", checkoutErr)
					}
					if len(cart.Items) != 1 || cart.Items[0].ID != cartLineID || cart.Items[0].VariantID != nil {
						t.Fatal("deletion did not preserve the unavailable cart line")
					}
				}
				var siblingStock int64
				pvmCheck(t, f.db.Get(&siblingStock, "SELECT stock FROM product_variants WHERE id=$1", sibling.ID()))
				if siblingStock != 3 {
					t.Fatalf("sibling stock changed: %d", siblingStock)
				}
			})
		}
	}
}
