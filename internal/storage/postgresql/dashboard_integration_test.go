package postgresql_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresDashboard(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := t.Context()
	other, err := f.m.CreateBrand(ctx, f.owner, "Second dashboard brand", "second-dashboard-brand")
	pvmCheck(t, err)
	order, bo := checkoutFulfillment(t, f, f.variant)
	attempt := approveSyntheticPayment(t, f, order)
	exec(t, f.db, `INSERT INTO brand_orders(order_id,brand_id,created_at)
 SELECT order_id,$2,created_at FROM brand_orders WHERE id=$1`, bo, other.ID())
	exec(t, f.db, `INSERT INTO order_items(order_id,product_variant_id,product_id,brand_id,product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 VALUES($1,900,900,$2,'Other-brand synthetic item','Black','M',1,76500,76500)`, order, other.ID())
	// Keep the finalized parent total and provider capture consistent with both order items.
	exec(t, f.db, "UPDATE orders SET total_kopecks=total_kopecks+76500 WHERE id=$1", order)
	exec(t, f.db, "UPDATE payment_attempts SET amount_kopecks=amount_kopecks+76500 WHERE id=$1", attempt.ID)
	exec(t, f.db, `INSERT INTO payment_attempts(id,order_id,status,amount_kopecks,return_url)
 SELECT repeat('a',32),order_id,'canceled',amount_kopecks,'https://example.test' FROM payment_attempts WHERE id=$1`, attempt.ID)
	exec(t, f.db, `INSERT INTO payment_refunds(id,payment_id,amount_kopecks,status)
 VALUES('dashboard-r1',$1,10,'manual_review'),('dashboard-r2',$1,20,'canceled')`, attempt.ID)
	exec(t, f.db, `INSERT INTO brand_fulfillments(brand_order_id,state,version,synthetic) VALUES ($1,'exception',1,true)`, bo)
	var submitted time.Time
	pvmCheck(t, f.db.Get(&submitted, "SELECT created_at FROM brand_orders WHERE id=$1", bo))
	start := submitted.UTC().Truncate(24 * time.Hour)
	exec(t, f.db, "UPDATE brand_orders SET created_at=$2 WHERE order_id=$1", order, start)
	range1 := usecase.DashboardRange{From: start, Until: start.AddDate(0, 0, 1)}
	var ownAmount string
	pvmCheck(t, f.db.Get(&ownAmount, "SELECT sum(subtotal_kopecks)::text FROM order_items WHERE order_id=$1 AND brand_id=$2", order, f.brand))
	owner, err := f.m.Dashboard(ctx, f.owner, f.brand, range1)
	pvmCheck(t, err)
	if owner.Finance.Commercial != nil || owner.Finance.Demo.Orders != 1 || owner.Finance.Demo.Paid != 1 || owner.Finance.Demo.GrossKopecks != ownAmount ||
		owner.Finance.Demo.UnallocatedRefundOrders != 1 || len(owner.Finance.Demo.Trend) != 1 || owner.Catalog.Published != 1 ||
		owner.Inventory.Unreconciled != 1 || len(*owner.Fulfillment) != 1 || !(*owner.Fulfillment)[0].Demo {
		t.Fatalf("incorrect owner overview: %+v %+v", owner, owner.Finance)
	}
	second, err := f.m.Dashboard(ctx, f.owner, other.ID(), range1)
	pvmCheck(t, err)
	if second.Finance.Demo.GrossKopecks != "76500" || second.Inventory.Variants != 0 || len(*second.Fulfillment) != 0 {
		t.Fatal("cross-brand aggregation")
	}
	cutoff, err := f.m.Dashboard(ctx, f.owner, f.brand, usecase.DashboardRange{From: start.AddDate(0, 0, -1), Until: start})
	pvmCheck(t, err)
	if cutoff.Finance.Demo.Orders != 0 || cutoff.Finance.Demo.GrossKopecks != "0" || cutoff.Finance.Demo.Trend == nil {
		t.Fatal("date bound or empty output")
	}
	// A normal unpaid order with both permanent markers false is excluded from
	// demo counts and cannot produce fake commercial sales.
	exec(t, f.db, `WITH ts AS (SELECT clock_timestamp() AS t), o AS (
 INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before)
 SELECT $1,'unpaid',100,t,t+interval '15 minutes' FROM ts RETURNING id,created_at
 ) INSERT INTO brand_orders(order_id,brand_id,created_at) SELECT id,$2,created_at FROM o`, f.owner, f.brand)
	owner, err = f.m.Dashboard(ctx, f.owner, f.brand, range1)
	pvmCheck(t, err)
	if owner.Finance.Commercial != nil || owner.Finance.Demo.Orders != 1 {
		t.Fatal("ordinary unpaid order entered financial metrics")
	}

	exec(t, f.db, `WITH o AS (
 INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before,is_demo)
 VALUES($1,'unpaid',100,$3::timestamptz,$3::timestamptz+interval '15 minutes',true) RETURNING id,created_at
 ) INSERT INTO brand_orders(order_id,brand_id,created_at) SELECT id,$2,created_at FROM o`, f.owner, f.brand, start)
	owner, err = f.m.Dashboard(ctx, f.owner, f.brand, range1)
	pvmCheck(t, err)
	if owner.Finance.Demo.Orders != 2 || owner.Finance.Demo.Paid != 1 || owner.Finance.Demo.GrossKopecks != ownAmount {
		t.Fatal("demo-only classification requires no payment flag")
	}
	staff := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "dashboard_staff")
	exec(t, f.db, `INSERT INTO brand_memberships(user_id,brand_id,role,status,joined_at,created_at,updated_at)
 VALUES($1,$2,'staff','active',now(),now(),now())`, staff, f.brand)
	for _, grants := range [][]string{{"editor"}, {"support"}, {"editor", "support"}} {
		pvmCheck(t, f.m.ChangeStaffGrants(ctx, f.owner, f.brand, staff, grants))
		view, err := f.m.Dashboard(ctx, staff, f.brand, range1)
		pvmCheck(t, err)
		body, err := json.Marshal(view)
		pvmCheck(t, err)
		editor := grants[0] == "editor"
		support := grants[0] == "support" || len(grants) == 2
		if strings.Contains(string(body), "finance") || view.Inventory == nil || (view.Catalog != nil) != editor || (view.Fulfillment != nil) != support {
			t.Fatalf("permission leak for %v", grants)
		}
	}
	if _, err = f.m.Dashboard(ctx, staff, other.ID(), range1); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("cross-brand request:", err)
	}
	exec(t, f.db, "UPDATE brand_memberships SET status='revoked',updated_at=now() WHERE user_id=$1 AND brand_id=$2", staff, f.brand)
	if _, err = f.m.Dashboard(ctx, staff, f.brand, range1); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("revoked request:", err)
	}
}

func TestPostgresDashboardCheckoutLockIndependence(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	_, err := shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	m := postgresql.NewManagement(f.db)
	err = m.WithinDashboard(ctx, f.brand, func(r usecase.DashboardTx) error {
		if _, err := r.Membership(ctx, f.owner); err != nil {
			return err
		}
		// Checkout must finish while the dashboard still owns its membership lock.
		child, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		orders := usecase.NewOrders(postgresql.NewOrders(f.db))
		_, err := orders.Checkout(child, f.owner)
		return err
	})
	pvmCheck(t, err)
	lock, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer lock.Rollback()
	_, err = lock.ExecContext(ctx, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand)
	pvmCheck(t, err)
	child, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	now := time.Now().UTC()
	_, err = f.m.Dashboard(child, f.owner, f.brand, usecase.DashboardRange{From: now.AddDate(0, 0, -1), Until: now.AddDate(0, 0, 1)})
	pvmCheck(t, err)
}
