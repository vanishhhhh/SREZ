//go:build marketqa

package main

import (
	"context"
	"errors"
	"fmt"

	"github.com/jmoiron/sqlx"
	"srez/internal/security"
	pg "srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func checkStaff(ctx context.Context, db sqlx.QueryerContext) error {
	var ok bool
	err := sqlx.GetContext(ctx, db, &ok, `WITH expected(user_id,role) AS (VALUES(4,'platform_admin'),(5,'finance_operator'))
 SELECT NOT EXISTS(SELECT FROM expected FULL JOIN platform_roles USING(user_id,role)
 WHERE expected.user_id IS NULL OR platform_roles.user_id IS NULL)`)
	if err != nil || !ok {
		return fmt.Errorf("unexpected platform roles: %v", err)
	}
	return nil
}
func verify(ctx context.Context, db *sqlx.DB, seed []byte, strict bool) error {
	if strict {
		if err := checkStaff(ctx, db); err != nil {
			return err
		}
		var ok bool
		if err := db.GetContext(ctx, &ok, `SELECT NOT EXISTS(SELECT FROM payment_attempts p WHERE origin<>'simulation'
 OR (status='succeeded' AND NOT EXISTS(SELECT FROM payment_operations c JOIN payment_operations s USING(payment_id)
 WHERE c.payment_id=p.id AND c.operation='create_requested' AND s.operation='succeeded'
 AND c.created_at<=p.provider_captured_at AND p.provider_captured_at<=s.created_at)))
 AND NOT EXISTS(SELECT FROM payment_refunds r WHERE NOT EXISTS(
 SELECT FROM payment_operations c JOIN payment_operations s USING(refund_id)
 WHERE c.refund_id=r.id AND c.operation='operator_refund_requested' AND s.operation='refund_succeeded' AND c.created_at<=s.created_at))`); err != nil || !ok {
			return fmt.Errorf("payment provenance or chronology: %v", err)
		}
	}
	checks := []struct{ name, query string }{
		{"access", `SELECT (SELECT count(*) FROM users)=15 AND (SELECT count(*) FROM brand_memberships)=3
 AND (SELECT count(*) FROM brand_memberships WHERE role='owner' AND status='active' AND brand_id=user_id AND user_id BETWEEN 1 AND 3)=3
 AND NOT EXISTS(SELECT FROM payment_refund_operators)`},
		{"catalog", `SELECT (SELECT count(*) FROM brands WHERE status='active' AND slug LIKE 'qa02-%')=3
 AND (SELECT count(*) FROM products WHERE status='published')=15
 AND (SELECT count(*) FROM product_variants WHERE sku LIKE 'QA02-%' AND stock>0)=45
 AND (SELECT price_kopecks FROM products WHERE id=1)=520000
 AND NOT EXISTS (SELECT FROM product_variants v WHERE v.stock+coalesce((SELECT sum(r.quantity) FROM order_reservations r WHERE r.product_variant_id=v.id AND r.released_at IS NULL),0)<>40)`},
		{"orders", `SELECT (SELECT count(*) FROM orders)=30 AND (SELECT count(DISTINCT user_id) FROM orders)=10
 AND (SELECT count(*) FROM brand_orders)=41 AND (SELECT count(*) FROM order_items)=43
 AND (SELECT count(*) FROM order_reservations)=43
 AND (SELECT count(*) FROM qa02_cases)=30
 AND NOT EXISTS (SELECT FROM qa02_cases c WHERE (source='simulation') <>
   EXISTS(SELECT FROM payment_attempts WHERE order_id=c.order_id))
 AND NOT EXISTS (SELECT FROM order_reservations r JOIN orders o ON o.id=r.order_id
   WHERE (r.consumed_at IS NOT NULL)<>(o.status='paid')
   OR (r.released_at IS NOT NULL)<>(o.status IN ('cancelled','expired')))
 AND NOT EXISTS (SELECT FROM orders o WHERE NOT payment_sandbox OR NOT is_demo OR total_kopecks IS DISTINCT FROM
 (SELECT sum(subtotal_kopecks-discount_kopecks) FROM order_items i WHERE i.order_id=o.id))
 AND NOT EXISTS (SELECT FROM order_items i JOIN products p ON p.id=i.product_id WHERE i.brand_id<>p.brand_id)
 AND (SELECT count(*) FROM order_delivery_snapshots)=30`},
		{"control", `SELECT (SELECT count(*) FROM orders WHERE id=1 AND status='paid' AND total_kopecks=3000000)=1
 AND (SELECT count(*) FROM brand_orders WHERE order_id=1 AND brand_id=id)=3
 AND (SELECT count(*) FROM order_items WHERE order_id=1)=3
 AND (SELECT count(*) FROM order_items WHERE order_id=1 AND quantity=1 AND discount_kopecks=0 AND
 (brand_id,product_name,unit_price_kopecks) IN ((1,'Футболка',500000),(2,'Джинсы',1000000),(3,'Куртка',1500000)))=3`},
		{"promo", `SELECT (SELECT count(*) FROM order_promocode_redemptions WHERE order_id IN (6,14) AND state='consumed' AND code='QA02-400' AND discount_kopecks=40000)=2
 AND (SELECT count(*) FROM order_items WHERE order_id IN (6,14) AND quantity=2 AND subtotal_kopecks=400000 AND discount_kopecks=40000)=2`},
		{"payments", `SELECT count(*)=28 AND bool_and(test AND currency='RUB' AND amount_kopecks=o.total_kopecks AND
  CASE p.order_id WHEN 11 THEN p.status='creating' AND p.provider_id IS NULL
   WHEN 12 THEN p.status='manual_review' AND provider_captured_at IS NULL
   WHEN 13 THEN p.status='pending' AND provider_captured_at IS NULL
   ELSE p.status='succeeded' AND provider_captured_at IS NOT NULL AND provider_captured_at=o.paid_at END)
 AND count(*) FILTER(WHERE p.provider_id LIKE 'qa02-sim-pay-%')=27
 FROM payment_attempts p JOIN orders o ON o.id=p.order_id`},
		{"refunds", `SELECT count(*)=4 AND count(DISTINCT p.order_id)=4 AND bool_and(r.status='succeeded' AND r.provider_id LIKE 'qa02-sim-%' AND
  (p.order_id,r.amount_kopecks) IN ((9,1000000),(10,1000000),(14,180000),(15,3000000)))
 FROM payment_refunds r JOIN payment_attempts p ON p.id=r.payment_id`},
	}
	for _, c := range checks {
		var ok bool
		if err := db.GetContext(ctx, &ok, c.query); err != nil || !ok {
			return fmt.Errorf("check %s: %v", c.name, err)
		}
	}
	pw := security.NewPasswords(1)
	for i, login := range accounts() {
		var hash string
		err := db.GetContext(ctx, &hash, `SELECT password_hash FROM users WHERE id=$1 AND username=$2 AND email_verified_at IS NOT NULL AND email=username||'@example.test'`, i+1, login)
		if err != nil {
			return err
		}
		ok, _, err := pw.Verify(ctx, credential(seed, login), hash)
		if err != nil || !ok {
			return fmt.Errorf("credentials mismatch for %s", login)
		}
	}
	m := usecase.NewManagement(pg.NewManagement(db))
	var total int
	for i, c := range cases() {
		id := i + 1
		var lifecycle string
		var buyer int
		if err := db.QueryRowContext(ctx, "SELECT user_id,status FROM orders JOIN qa02_cases ON order_id=id WHERE id=$1 AND scenario=$2", id, c.scenario).Scan(&buyer, &lifecycle); err != nil {
			return err
		}
		state := map[string]string{"full": "refunded", "partial": "partially_refunded", "promo-refund": "partially_refunded",
			"manual": "manual_review", "unknown": "pending", "pending": "pending", "unpaid": "unpaid", "cancelled": "unpaid"}[c.scenario]
		if state == "" {
			state = "paid"
		}
		valid := lifecycle == "paid"
		switch state {
		case "unpaid", "manual_review", "pending":
			valid = lifecycle == "unpaid" || lifecycle == "expired"
		}
		if c.scenario == "cancelled" {
			valid = lifecycle == "cancelled"
		}
		if !valid || buyer != 6+i%10 {
			return fmt.Errorf("order %d wrong lifecycle/owner: %s", id, lifecycle)
		}
		var ids []struct {
			ID    int64
			Brand int64
		}
		if err := db.SelectContext(ctx, &ids, "SELECT id,brand_id AS brand FROM brand_orders WHERE order_id=$1 ORDER BY id", id); err != nil {
			return err
		}
		want := map[int64][]product{}
		for _, n := range c.products {
			b := int64(1 + (n-1)/5)
			want[b] = append(want[b], catalog[n-1])
		}
		if len(ids) != len(want) {
			return fmt.Errorf("order %d split", id)
		}
		for _, bo := range ids {
			b := bo.Brand
			detail, items, err := m.BrandOrder(ctx, b, b, bo.ID, 0)
			if err != nil || !detail.Sandbox || detail.Lifecycle != lifecycle || detail.PaymentState != state || len(items) != len(want[b]) || len(items) == 0 {
				return fmt.Errorf("order %d brand %d projection=%s expected=%s: %v", id, b, detail.PaymentState, state, err)
			}
			var sum int64
			for j, item := range items {
				p := want[b][j]
				if item.Name != p.name || item.Quantity != c.quantity || item.UnitPrice != p.price || item.Subtotal != p.price*c.quantity {
					return fmt.Errorf("order %d snapshot", id)
				}
				sum += item.Subtotal - item.Discount
			}
			if detail.Total != sum {
				return fmt.Errorf("order %d brand %d total", id, b)
			}
			if id == 1 {
				for _, other := range []int64{1, 2, 3, 4, 5, 6} {
					if other == b {
						continue
					}
					if _, _, err = m.BrandOrder(ctx, other, b, bo.ID, 0); !errors.Is(err, usecase.ErrResourceHidden) {
						return fmt.Errorf("foreign access %d to %d: %v", other, b, err)
					}
					if other <= 3 {
						if _, _, err = m.BrandOrder(ctx, other, other, bo.ID, 0); !errors.Is(err, usecase.ErrResourceHidden) {
							return fmt.Errorf("cross-brand ID: %v", err)
						}
					}
				}
			}
			total++
		}
	}
	fmt.Printf("QA02 SIMULATION ONLY | 15 users, 3 brands, 15 products, 45 variants, 30 orders, %d brand orders | control #1 RUB 30000 | PASS\n", total)
	return nil
}
