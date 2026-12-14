package postgresql_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func inventoryCommand(brand, variant, seq int64, action entities.InventoryAction, version, item, qty int64) entities.InventoryCommand {
	return entities.InventoryCommand{
		BrandID: brand, VariantID: variant, OrderItemID: item, ExpectedVersion: version,
		Quantity: qty, SourceKey: fmt.Sprintf("10000000-0000-4000-8000-%012x", seq),
		Action: action, Reason: "synthetic_decision",
	}
}

// A synthetic order item without a legacy checkout reservation models the
// input to the future integrated stock path without changing catalog stock.
func seedInventoryOrderItem(t *testing.T, f pvmFixture, demo bool) int64 {
	t.Helper()
	ctx := t.Context()
	var order, item int64
	pvmCheck(t, f.db.GetContext(ctx, &order, `
 WITH instant AS (SELECT clock_timestamp() AS t)
 INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before,is_demo)
 SELECT $1,'unpaid',100,t,t+interval '15 minutes',$2 FROM instant RETURNING id`, f.owner, demo))
	exec(t, f.db, "INSERT INTO brand_orders(order_id,brand_id,created_at) SELECT id,$2,created_at FROM orders WHERE id=$1", order, f.brand)
	pvmCheck(t, f.db.GetContext(ctx, &item, `
 INSERT INTO order_items (order_id,product_variant_id,product_id,brand_id,product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 VALUES ($1,$2,$3,$4,'Synthetic','Black','M',1,100,100) RETURNING id`, order, f.variant, f.product, f.brand))
	return item
}

func TestPostgresInventoryCoreTransitions(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	item := seedInventoryOrderItem(t, f, false)
	second := seedInventoryOrderItem(t, f, false)
	demo := seedInventoryOrderItem(t, f, true)
	command := func(seq int64, action entities.InventoryAction, version, item, qty int64) entities.InventoryCommand {
		return inventoryCommand(f.brand, f.variant, seq, action, version, item, qty)
	}
	operator := func(cmd entities.InventoryCommand) {
		t.Helper()
		applied, err := f.m.StageInventory(ctx, f.owner, cmd)
		if !applied || err != nil {
			t.Fatalf("%s: applied=%t err=%v", cmd.Action, applied, err)
		}
	}
	system := func(cmd entities.InventoryCommand) {
		t.Helper()
		applied, err := f.m.StageOrderInventory(ctx, cmd)
		if !applied || err != nil {
			t.Fatalf("%s: applied=%t err=%v", cmd.Action, applied, err)
		}
	}
	initial := command(1, entities.InventoryInitialize, 0, 0, 2)
	operator(initial)
	var legacy int64
	pvmCheck(t, f.db.Get(&legacy, "SELECT legacy_available FROM inventory_movements WHERE kind='initial_count'"))
	if legacy != 1 {
		t.Fatal("opening reconciliation did not preserve the observed legacy available", legacy)
	}
	if applied, err := f.m.StageInventory(ctx, f.owner, initial); applied || err != nil {
		t.Fatalf("exact replay: %t %v", applied, err)
	}
	conflict := initial
	conflict.Quantity++
	if _, err := f.m.StageInventory(ctx, f.owner, conflict); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("operation source reused with different count", err)
	}
	if _, err := f.m.StageOrderInventory(ctx, command(2, entities.InventoryReserve, 1, demo, 1)); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("demo reservation entered staged sellable inventory", err)
	}
	other, err := f.m.CreateBrand(ctx, f.owner, "Inventory Other", "inventory-core-other")
	pvmCheck(t, err)
	cross := command(3, entities.InventoryReserve, 1, item, 1)
	cross.BrandID = other.ID()
	if _, err := f.m.StageOrderInventory(ctx, cross); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("cross-warehouse command", err)
	}
	system(command(4, entities.InventoryReserve, 1, item, 1))
	system(command(5, entities.InventoryAllocate, 2, item, 1))
	if _, err := f.m.StageInventory(ctx, f.owner, command(6, entities.InventoryCorrect, 3, 0, 0)); err == nil {
		t.Fatal("count below allocation accepted")
	}
	operator(command(7, entities.InventoryConsume, 3, item, 1))
	operator(command(8, entities.InventoryRestock, 4, 0, 1))
	system(command(9, entities.InventoryReserve, 5, second, 1))
	system(command(10, entities.InventoryAllocate, 6, second, 1))
	operator(command(11, entities.InventoryReleaseAllocated, 7, second, 1))
	operator(command(12, entities.InventoryReplenish, 8, 0, 4))
	operator(command(13, entities.InventoryCorrect, 9, 0, 5))

	var balance entities.InventoryBalance
	pvmCheck(t, f.db.Get(&balance, "SELECT on_hand,held,allocated,version FROM inventory_balances"))
	if balance != (entities.InventoryBalance{OnHand: 5, Version: 10}) || count(t, f.db, "inventory_movements") != 10 {
		t.Fatal(balance)
	}
	var states []string
	pvmCheck(t, f.db.Select(&states, "SELECT state FROM inventory_obligations ORDER BY order_item_id"))
	if len(states) != 2 || states[0] != "consumed" || states[1] != "released" {
		t.Fatal(states)
	}
	var totals entities.InventoryBalance
	pvmCheck(t, f.db.Get(&totals, "SELECT sum(on_hand_delta)::bigint AS on_hand,sum(held_delta)::bigint AS held,sum(allocated_delta)::bigint AS allocated, count(*) AS version FROM inventory_movements"))
	if totals != balance {
		t.Fatal("movement journal does not balance", totals, balance)
	}
	// Fail after changing the balance and inserting the obligation, at the journal boundary.
	third := seedInventoryOrderItem(t, f, false)
	exec(t, f.db, "ALTER TABLE inventory_movements ADD CONSTRAINT qa_reject_journal CHECK (reason_code <> 'reject_journal')")
	failed := command(14, entities.InventoryReserve, 10, third, 1)
	failed.Reason = "reject_journal"
	if _, err := f.m.StageOrderInventory(ctx, failed); err == nil {
		t.Fatal("expected journal failure")
	}
	var after entities.InventoryBalance
	pvmCheck(t, f.db.Get(&after, "SELECT on_hand,held,allocated,version FROM inventory_balances"))
	if after != balance || count(t, f.db, "inventory_obligations") != 2 || count(t, f.db, "inventory_movements") != 10 {
		t.Fatal("journal failure left a partial transition")
	}
	if _, err := f.m.StageInventory(ctx, f.owner, command(15, entities.InventoryReplenish, 9, 0, 1)); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("stale version accepted", err)
	}
	if _, err := f.db.Exec("DELETE FROM order_items WHERE id=$1", item); err == nil {
		t.Fatal("historical order item deleted")
	}
	var pg *pq.Error
	if _, err := f.db.Exec(`
 INSERT INTO inventory_obligations (order_item_id,brand_id,variant_id,product_id,quantity,state)
 VALUES ($1,$2,$3,$4,2,'held')`, third, f.brand, f.variant, f.product); !errors.As(err, &pg) || pg.Code != "23503" {
		t.Fatal("obligation detached from order-item quantity", err)
	}
	if _, err := f.db.Exec("UPDATE inventory_obligations SET state='held' WHERE order_item_id=$1", item); !errors.As(err, &pg) || pg.Code != "23514" {
		t.Fatal("terminal obligation rewritten", err)
	}
	card, err := f.m.InventoryVariant(ctx, f.owner, f.brand, f.variant)
	pvmCheck(t, err)
	if card.Reconciliation != "unreconciled" || card.Available != 1 || card.OnHand != nil {
		t.Fatal("staged balance affected normal catalog projection", card)
	}
	history, err := f.m.InventoryHistory(ctx, f.owner, f.brand, f.variant, 50, "")
	pvmCheck(t, err)
	if len(history.Items) != 0 {
		t.Fatal("staged movements appeared in customer-facing workspace history", history)
	}
}

func TestPostgresInventoryCoreCompetingTransitions(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	first, second := seedInventoryOrderItem(t, f, false), seedInventoryOrderItem(t, f, false)
	command := func(seq int64, action entities.InventoryAction, version, item int64) entities.InventoryCommand {
		return inventoryCommand(f.brand, f.variant, seq, action, version, item, 1)
	}
	race := func(a, b entities.InventoryCommand, submit func(context.Context, entities.InventoryCommand) (bool, error)) int {
		t.Helper()
		// Hold the common brand lock until both goroutines are ready to contend.
		barrier, err := f.db.BeginTxx(ctx, nil)
		pvmCheck(t, err)
		defer barrier.Rollback()
		var id int64
		pvmCheck(t, barrier.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
		ready := make(chan struct{}, 2)
		results := make(chan int, 2)
		for index, cmd := range []entities.InventoryCommand{a, b} {
			go func() {
				ready <- struct{}{}
				applied, err := submit(ctx, cmd)
				if applied && err == nil {
					results <- index
				} else if errors.Is(err, usecase.ErrInventoryConflict) {
					results <- -1
				} else {
					t.Errorf("unexpected competing result: applied=%t err=%v", applied, err)
					results <- -2
				}
			}()
		}
		<-ready
		<-ready
		pvmCheck(t, barrier.Commit())
		x, y := <-results, <-results
		if x == -1 && y >= 0 {
			return y
		}
		if y == -1 && x >= 0 {
			return x
		}
		t.Fatalf("expected exactly one committed command: %d %d", x, y)
		return -1
	}
	actor := func(ctx context.Context, cmd entities.InventoryCommand) (bool, error) {
		return f.m.StageInventory(ctx, f.owner, cmd)
	}
	_, err := actor(ctx, command(1, entities.InventoryInitialize, 0, 0))
	pvmCheck(t, err)
	winner := race(command(2, entities.InventoryReserve, 1, first), command(3, entities.InventoryReserve, 1, second), f.m.StageOrderInventory)
	item := []int64{first, second}[winner]
	outcome := race(command(4, entities.InventoryRelease, 2, item), command(5, entities.InventoryAllocate, 2, item), f.m.StageOrderInventory)
	race(command(6, entities.InventoryReplenish, 3, 0), command(7, entities.InventoryRestock, 3, 0), actor)
	var balance entities.InventoryBalance
	pvmCheck(t, f.db.Get(&balance, "SELECT on_hand,held,allocated,version FROM inventory_balances"))
	var state string
	pvmCheck(t, f.db.Get(&state, "SELECT state FROM inventory_obligations WHERE order_item_id=$1", item))
	if balance.OnHand != 2 || balance.Held != 0 || balance.Allocated != int64(outcome) || balance.Version != 4 ||
		state != []string{"released", "allocated"}[outcome] || count(t, f.db, "inventory_movements") != 4 || count(t, f.db, "inventory_obligations") != 1 {
		t.Fatal(balance, state)
	}
}

func TestPostgresInventoryCoreAuthorizationAndLegacyGuard(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	staff := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "inventory_core_editor")
	_, err := f.m.Invite(ctx, f.owner, f.brand, "inventory_core_editor", "editor")
	pvmCheck(t, err)
	_, err = f.m.Invitation(ctx, staff, f.brand, true)
	pvmCheck(t, err)
	initial := inventoryCommand(f.brand, f.variant, 1, entities.InventoryInitialize, 0, 0, 4)
	if _, err = f.m.StageInventory(ctx, staff, initial); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("editor approved opening reconciliation", err)
	}
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	orders := usecase.NewOrders(postgresql.NewOrders(f.db))
	_, err = shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	if _, err = f.m.StageInventory(ctx, f.owner, initial); !errors.Is(err, usecase.ErrInventoryConflict) {
		t.Fatal("opening balance ignored legacy held stock", err)
	}
	_, err = orders.Cancel(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	_, err = f.m.StageInventory(ctx, f.owner, initial)
	pvmCheck(t, err)
	replenish := inventoryCommand(f.brand, f.variant, 2, entities.InventoryReplenish, 1, 0, 2)
	_, err = f.m.StageInventory(ctx, staff, replenish)
	pvmCheck(t, err)
	pvmCheck(t, f.m.ChangeStaffGrants(ctx, f.owner, f.brand, staff, []string{"support"}))
	if _, err = f.m.StageInventory(ctx, staff, replenish); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("replay bypassed current permissions", err)
	}
}
