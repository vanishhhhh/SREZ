package postgresql

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/lib/pq"
	"srez/internal/usecase"
)

func (s *Orders) WithinPromoPreview(ctx context.Context, uid int64, fn func(usecase.PromoQuoteTx) error) error {
	tx, err := s.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = fn(&cartTx{tx: tx, userID: uid, paymentSandbox: s.sandbox, promoSandbox: s.promoSandbox}); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Orders) EnablePromoSandbox() { s.promoSandbox = true }
func (t *cartTx) PromoCheckoutAllowed(ctx context.Context) (allowed bool, err error) {
	if !t.paymentSandbox || !t.promoSandbox {
		return false, nil
	}
	err = t.tx.GetContext(ctx, &allowed, `SELECT
  (current_database()='srez_payments_sandbox' AND NOT demo) OR (current_database()='srez' AND demo)
  FROM deployment_mode WHERE singleton FOR SHARE`)
	return
}
func (t *cartTx) PromoClock(ctx context.Context) (now time.Time, err error) {
	err = t.tx.GetContext(ctx, &now, "SELECT clock_timestamp()")
	return now.UTC(), err
}
func (t *cartTx) CartPromotions(ctx context.Context, code string, brands []int64) ([]usecase.CartPromotion, error) {
	query := `SELECT ` + promoProjection + `, b.status='active' AS brand_active, b.name AS brand_name
 FROM promocodes p JOIN brands b ON b.id=p.brand_id`
	args := []any{t.userID}
	if code == "" {
		query += ` JOIN cart_promocodes c ON c.promocode_id=p.id AND c.brand_id=p.brand_id WHERE c.user_id=$1`
	} else {
		query += ` WHERE p.code=$1 AND p.brand_id=ANY($2)`
		args = []any{code, pq.Array(brands)}
	}
	var rows []struct {
		promoRow
		Active    bool   `db:"brand_active"`
		BrandName string `db:"brand_name"`
	}
	if err := t.tx.SelectContext(ctx, &rows, query, args...); err != nil {
		return nil, err
	}
	out := make([]usecase.CartPromotion, 0, len(rows))
	for _, r := range rows {
		p := r.campaign()
		out = append(out, usecase.CartPromotion{BrandName: r.BrandName, ID: p.ID, BrandID: p.BrandID, Revision: p.Revision, Code: p.Code, Terms: p.Terms, Active: r.Active && p.Enabled})
	}
	return out, nil
}
func (t *cartTx) PromoHistory(ctx context.Context, promo, brand int64) (out usecase.PromoHistory, err error) {
	err = t.tx.QueryRowxContext(ctx, `
 SELECT (SELECT count(*) FROM order_promocode_redemptions WHERE promocode_id=$1 AND state IN ('held','consumed')),
 (SELECT count(*) FROM order_promocode_redemptions WHERE promocode_id=$1 AND buyer_id=$2 AND state IN ('held','consumed')),
 EXISTS (SELECT 1 FROM orders o JOIN brand_orders b ON b.order_id=o.id
 WHERE o.user_id=$2 AND b.brand_id=$3 AND (o.payment_sandbox OR o.is_demo)=$4 AND o.status IN ('unpaid','paid')),
 EXISTS (SELECT 1 FROM order_promocode_redemptions r JOIN orders o ON o.id=r.order_id
 WHERE r.buyer_id=$2 AND r.brand_id=$3 AND r.first_purchase_only AND r.state='held' AND (o.payment_sandbox OR o.is_demo)=$4)`,
		promo, t.userID, brand, t.paymentSandbox).Scan(&out.Global, &out.Buyer, &out.Prior, &out.FirstHeld)
	return
}
func (t *cartTx) SetCartPromotion(ctx context.Context, brand, promo int64) error {
	if promo == 0 {
		_, err := t.tx.ExecContext(ctx, "DELETE FROM cart_promocodes WHERE user_id=$1 AND brand_id=$2", t.userID, brand)
		return err
	}
	_, err := t.tx.ExecContext(ctx, `INSERT INTO cart_promocodes(user_id,brand_id,promocode_id) VALUES($1,$2,$3)
 ON CONFLICT (user_id,brand_id) DO UPDATE SET promocode_id=EXCLUDED.promocode_id`, t.userID, brand, promo)
	return err
}
func (t *cartTx) CheckoutReplay(ctx context.Context, key string, hash [32]byte) (int64, error) {
	var order int64
	var prior []byte
	err := t.tx.QueryRowxContext(ctx, `SELECT order_id,request_hash FROM promocode_checkout_requests
 WHERE buyer_id=$1 AND request_key=$2`, t.userID, key).Scan(&order, &prior)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err == nil && !slices.Equal(prior, hash[:]) {
		return 0, usecase.ErrConflict
	}
	return order, err
}
func (t *cartTx) RecordCheckout(ctx context.Context, key string, hash [32]byte, id int64) error {
	_, err := t.tx.ExecContext(ctx, `INSERT INTO promocode_checkout_requests(buyer_id,request_key,request_hash,order_id) VALUES($1,$2,$3,$4)`, t.userID, key, hash[:], id)
	return err
}
func (t *cartTx) ReservePromotions(ctx context.Context, id int64, promos []usecase.QuotePromotion, now time.Time) error {
	for _, promo := range promos {
		_, err := t.tx.ExecContext(ctx, `UPDATE promocodes SET terms_locked_at=GREATEST(created_at,$3),
   revision=revision+1,updated_at=GREATEST(updated_at,$3)
   WHERE id=$1 AND brand_id=$2 AND terms_locked_at IS NULL`, promo.ID, promo.BrandID, now)
		if err != nil {
			return err
		}
		conditions, err := json.Marshal(promo.Terms)
		if err != nil {
			return err
		}
		err = changedRow(t.tx.ExecContext(ctx, `INSERT INTO order_promocode_redemptions
   (order_id,brand_id,buyer_id,promocode_id,promo_revision,code,conditions,first_purchase_only,eligible_gross_kopecks,discount_kopecks,held_at)
   SELECT $1,p.brand_id,$2,p.id,p.revision,p.code,$5::jsonb,p.first_purchase_only,$6,$7,$8
   FROM promocodes p WHERE p.id=$3 AND p.brand_id=$4`, id, t.userID, promo.ID, promo.BrandID, string(conditions), promo.Eligible, promo.Discount, now))
		if err != nil {
			return err
		}
	}
	_, err := t.tx.ExecContext(ctx, "DELETE FROM cart_promocodes WHERE user_id=$1", t.userID)
	return err
}
func (s *Orders) ReservePromoAttempt(ctx context.Context, actor, ip string) (bool, error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var now time.Time
	if err = tx.GetContext(ctx, &now, "SELECT date_trunc('minute',clock_timestamp())"); err != nil {
		return false, err
	}
	for _, budget := range []struct {
		key   string
		limit int
	}{{"global", 120}, {"user:" + actor, 10}, {"ip:" + ip, 30}} {
		var used int
		err = tx.GetContext(ctx, &used, `INSERT INTO promocode_apply_budgets AS bucket(budget_key,window_start,used)
    VALUES($1,$2,1) ON CONFLICT (budget_key,window_start) DO UPDATE SET used=bucket.used+1
    WHERE bucket.used<$3 RETURNING used`, budget.key, now, budget.limit)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if budget.key == "global" && used == 1 {
			if _, err = tx.ExecContext(ctx, "DELETE FROM promocode_apply_budgets WHERE window_start<$1", now.Add(-time.Hour)); err != nil {
				return false, err
			}
		}
	}
	return true, tx.Commit()
}
func (s *Orders) OrderPromotionCodes(ctx context.Context, uid, orderID int64) (map[int64]map[int64]string, error) {
	var rows []struct {
		Order int64  `db:"order_id"`
		Brand int64  `db:"brand_id"`
		Code  string `db:"code"`
	}
	err := s.db.SelectContext(ctx, &rows, `SELECT order_id,brand_id,code FROM order_promocode_redemptions WHERE buyer_id=$1 AND ($2::bigint=0 OR order_id=$2)`, uid, orderID)
	if err != nil {
		return nil, err
	}
	out := map[int64]map[int64]string{}
	for _, r := range rows {
		if out[r.Order] == nil {
			out[r.Order] = map[int64]string{}
		}
		out[r.Order][r.Brand] = r.Code
	}
	return out, nil
}

func (t *cartTx) GuardLegacyCheckout(ctx context.Context) error {
	var selected, firstHeld bool
	err := t.tx.QueryRowxContext(ctx, `
 SELECT EXISTS(SELECT 1 FROM cart_promocodes WHERE user_id=$1),
 EXISTS (
  SELECT 1 FROM cart_items c JOIN product_variants v ON v.id=c.product_variant_id
   JOIN product_colors pc ON pc.id=v.product_color_id JOIN products p ON p.id=pc.product_id
   JOIN order_promocode_redemptions r ON r.buyer_id=c.user_id AND r.brand_id=p.brand_id
   JOIN orders o ON o.id=r.order_id
   WHERE c.user_id=$1 AND r.first_purchase_only AND r.state='held' AND (o.payment_sandbox OR o.is_demo)=$2
 )`, t.userID, t.paymentSandbox).Scan(&selected, &firstHeld)
	if err != nil {
		return err
	}
	if selected {
		return usecase.ErrPricingVersion
	}
	if firstHeld {
		return usecase.ErrFirstPurchasePending
	}
	return nil
}
