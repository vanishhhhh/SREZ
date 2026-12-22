package postgresql

import (
	"context"
	"database/sql"
	"errors"

	"github.com/jmoiron/sqlx"
	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/usecase"
)

type Payments struct {
	db     *sqlx.DB
	origin string
}

func NewPayments(db *sqlx.DB) *Payments             { return &Payments{db, "unknown"} }
func NewYooKassaTestPayments(db *sqlx.DB) *Payments { return &Payments{db, "yookassa_test"} }
func NewSimulatedPayments(db *sqlx.DB) *Payments    { return &Payments{db, "simulation"} }

const attemptCols = "id,order_id,amount_kopecks,COALESCE(provider_id,'') AS provider_id,status,redirect_url,return_url,created_at,claim_generation"
const refundCols = "r.id,r.payment_id,r.amount_kopecks,COALESCE(r.provider_id,'') AS provider_id,p.provider_id AS provider_payment_id,r.status,r.created_at,r.claim_generation"

func paymentRead(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return payments.ErrNotFound
	}
	return err
}
func (s *Payments) transact(ctx context.Context, fn func(*sqlx.Tx) error) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}
func recordPayment(ctx context.Context, tx *sqlx.Tx, payment string, refund *string, op string) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO payment_operations(payment_id,refund_id,operation) VALUES($1,$2,$3)", payment, refund, op)
	return err
}

type payableOrder struct {
	Status string `db:"status"`
	Amount int64  `db:"total_kopecks"`
	Live   bool   `db:"live"`
}

func lockPayableOrder(ctx context.Context, tx *sqlx.Tx, id, user int64) (payableOrder, error) {
	var order payableOrder
	// Check the deadline in a new statement after acquiring the lock.
	err := tx.GetContext(ctx, &order, `SELECT status,total_kopecks,false AS live FROM orders
 WHERE id=$1 AND payment_sandbox AND ($2::bigint=0 OR user_id=$2) FOR UPDATE`, id, user)
	if err != nil {
		return order, paymentRead(err)
	}
	err = tx.GetContext(ctx, &order.Live, `SELECT cancel_before>clock_timestamp() FROM orders WHERE id=$1`, id)
	return order, err
}

func (s *Payments) Begin(ctx context.Context, user, id int64, key, returnURL string) (a payments.Attempt, err error) {
	if user <= 0 {
		return a, payments.ErrNotFound
	}
	err = s.transact(ctx, func(tx *sqlx.Tx) error {
		order, err := lockPayableOrder(ctx, tx, id, user)
		if err != nil {
			return err
		}
		if order.Status != "unpaid" || !order.Live {
			return payments.ErrConflict
		}
		err = tx.GetContext(ctx, &a, "SELECT "+attemptCols+" FROM payment_attempts WHERE order_id=$1 AND status<>'canceled'", id)
		if err == nil {
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err = tx.GetContext(ctx, &a, `INSERT INTO payment_attempts(id,order_id,amount_kopecks,status,return_url,next_check_at,origin)
    VALUES($1,$2,$3,'creating',$4,clock_timestamp()+interval '20 seconds',$5) RETURNING `+attemptCols, key, id, order.Amount, returnURL, s.origin); err != nil {
			return err
		}
		return recordPayment(ctx, tx, a.ID, nil, "create_requested")
	})
	return a, err
}
func (s *Payments) View(ctx context.Context, user, id int64) (v payments.View, err error) {
	var view struct {
		Status        *string `db:"status"`
		Redirect      *string `db:"redirect_url"`
		Unpaid        bool    `db:"unpaid"`
		Refunded      int64   `db:"refunded"`
		Sandbox       bool    `db:"payment_sandbox"`
		RefundFailed  bool    `db:"refund_failed"`
		RefundPending bool    `db:"refund_pending"`
	}
	err = s.db.GetContext(ctx, &view, `SELECT p.status,p.redirect_url,o.payment_sandbox,
 o.status='unpaid' AND o.cancel_before>clock_timestamp() AS unpaid,
 COALESCE((SELECT SUM(r.amount_kopecks) FROM payment_refunds r WHERE r.payment_id=p.id AND r.status='succeeded'),0)::bigint AS refunded,
 EXISTS(SELECT 1 FROM payment_refunds r WHERE r.payment_id=p.id AND r.status IN ('creating','pending')) AS refund_pending,
 EXISTS(SELECT 1 FROM payment_refunds r WHERE r.payment_id=p.id AND r.status IN ('canceled','manual_review')) AS refund_failed
 FROM orders o LEFT JOIN LATERAL (SELECT id,status,redirect_url FROM payment_attempts WHERE order_id=o.id ORDER BY created_at DESC,id DESC LIMIT 1) p ON true
 WHERE o.id=$1 AND o.user_id=$2`, id, user)
	if err != nil {
		return v, paymentRead(err)
	}
	if !view.Sandbox {
		return v, nil
	}
	v.RefundFailed = view.RefundFailed
	v.Enabled, v.Test, v.Status, v.Refunded, v.RefundPending = true, true, "not_started", view.Refunded, view.RefundPending
	if view.Status != nil {
		v.Status = *view.Status
	}
	v.CanPay = view.Unpaid && (v.Status == "not_started" || v.Status == "canceled" || v.Status == "creating" || v.Status == "pending")
	if view.Unpaid && v.Status == "pending" && view.Redirect != nil {
		v.ConfirmationURL = *view.Redirect
	}
	return v, nil
}
func (s *Payments) ByProvider(ctx context.Context, id string) (a payments.Attempt, err error) {
	err = s.db.GetContext(ctx, &a, "SELECT "+attemptCols+" FROM payment_attempts WHERE provider_id=$1", id)
	return a, paymentRead(err)
}
func (s *Payments) Current(ctx context.Context, user, id int64) (a payments.Attempt, err error) {
	err = s.db.GetContext(ctx, &a, "SELECT "+attemptCols+` FROM payment_attempts WHERE order_id IN
 (SELECT id FROM orders WHERE id=$1 AND user_id=$2 AND payment_sandbox) ORDER BY created_at DESC,id DESC LIMIT 1`, id, user)
	return a, paymentRead(err)
}

// Every observation carries its original generation. Workers require a live
// lease, while synchronous requests may persist only without a live lease.
func activeClaim(ctx context.Context, tx *sqlx.Tx, table, id string, claim int64, leased bool) (bool, error) {
	var active bool
	err := tx.GetContext(ctx, &active, "SELECT claim_generation=$2 AND (COALESCE(lease_until>clock_timestamp(),false)=$3) FROM "+table+" WHERE id=$1", id, claim, leased)
	return active, err
}

func (s *Payments) Apply(ctx context.Context, initial payments.Attempt, observed payments.ProviderPayment) error {
	return s.transact(ctx, func(tx *sqlx.Tx) error {
		// Active settlement shares catalog locks with checkout and cancellation.
		if observed.Status == "succeeded" {
			if err := lockOrderCatalog(ctx, tx, 0, initial.OrderID); err != nil {
				if errors.Is(err, usecase.ErrResourceHidden) {
					return payments.ErrNotFound
				}
				return err
			}
			if err := lockInventoryDeployment(ctx, tx); err != nil {
				return err
			}
		}
		order, err := lockPayableOrder(ctx, tx, initial.OrderID, 0)
		if err != nil {
			return err
		}
		var a payments.Attempt
		if err = tx.GetContext(ctx, &a, "SELECT "+attemptCols+" FROM payment_attempts WHERE id=$1 AND order_id=$2 FOR UPDATE", initial.ID, initial.OrderID); err != nil {
			return err
		}
		if active, err := activeClaim(ctx, tx, "payment_attempts", a.ID, initial.Claim, initial.Leased); err != nil || !active {
			return err
		}
		if a.Amount != order.Amount || a.Amount != observed.Amount || (a.ProviderID != "" && a.ProviderID != observed.ID) {
			return payments.ErrProvider
		}
		switch a.Status {
		case "succeeded", "late_succeeded", "canceled":
			return nil
		}
		status := observed.Status
		captureValid := !observed.CapturedAt.IsZero() && !observed.CapturedAt.Before(a.Created)
		if status == "succeeded" && captureValid {
			if err := tx.GetContext(ctx, &captureValid, "SELECT $1::timestamptz<=clock_timestamp()", observed.CapturedAt); err != nil {
				return err
			}
		}
		if status == "succeeded" && !captureValid {
			status = "manual_review"
		}
		if a.Status == "manual_review" && status != "succeeded" && status != "canceled" {
			status = "manual_review"
		}
		if a.Status == "waiting_for_capture" && status == "pending" {
			return nil
		}
		if status == "succeeded" {
			result, err := tx.ExecContext(ctx, `
   UPDATE orders SET status='paid',paid_at=$2
   WHERE id=$1 AND status='unpaid' AND $2>=created_at AND $2<cancel_before
   AND promo_order_balanced($1,'held') IS TRUE
   AND EXISTS(SELECT 1 FROM order_items WHERE order_id=$1)
   AND NOT EXISTS(
    SELECT 1 FROM order_items i
    LEFT JOIN order_reservations r ON r.order_id=i.order_id AND r.product_variant_id=i.product_variant_id
    LEFT JOIN inventory_obligations io ON io.order_item_id=i.id
    WHERE i.order_id=$1 AND NOT COALESCE(CASE WHEN io.order_item_id IS NULL
      THEN r.quantity=i.quantity AND r.released_at IS NULL AND r.consumed_at IS NULL
      ELSE io.state='held' AND r.order_id IS NULL
           AND current_database()='srez_payments_sandbox'
           AND NOT (SELECT demo FROM deployment_mode WHERE singleton)
    END,false))`, a.OrderID, observed.CapturedAt)
			if err != nil {
				return err
			}
			affected, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if affected == 1 {
				if _, err = tx.ExecContext(ctx, `UPDATE order_promocode_redemptions SET state='consumed',
   settled_at=GREATEST(held_at,$2),settlement_reason='capture' WHERE order_id=$1 AND state='held'`, a.OrderID, observed.CapturedAt); err != nil {
					return err
				}
				if err = transitionOrderInventory(ctx, tx, a.OrderID, entities.InventoryAllocate, "payment_allocated"); err != nil {
					return err
				}
				if _, err = tx.ExecContext(ctx, `UPDATE order_reservations SET consumed_at=clock_timestamp()
    WHERE order_id=$1 AND released_at IS NULL AND consumed_at IS NULL`, a.OrderID); err != nil {
					return err
				}
			} else {
				status = "late_succeeded"
			}
		}
		redirect := observed.Redirect
		if status == "pending" && redirect == "" {
			redirect = a.Redirect
		}
		if status != "pending" {
			redirect = ""
		}
		if _, err = tx.ExecContext(ctx, `UPDATE payment_attempts SET provider_id=$2,status=$3,redirect_url=$4,
  updated_at=clock_timestamp(),next_check_at=clock_timestamp()+interval '15 seconds',
  lease_until=NULL,claim_generation=claim_generation+1,provider_captured_at=COALESCE($5::timestamptz,provider_captured_at) WHERE id=$1`, a.ID, observed.ID, status, redirect, captureEvidence(status, observed)); err != nil {
			return err
		}
		if a.Status != status {
			if err = recordPayment(ctx, tx, a.ID, nil, status); err != nil {
				return err
			}
		}
		if status != "late_succeeded" {
			return nil
		}
		refund := "late-" + a.ID
		if _, err = tx.ExecContext(ctx, `INSERT INTO payment_refunds(id,payment_id,amount_kopecks,status) VALUES($1,$2,$3,'creating')`, refund, a.ID, a.Amount); err != nil {
			return err
		}
		return recordPayment(ctx, tx, a.ID, &refund, "late_refund_requested")
	})
}

func captureEvidence(status string, observed payments.ProviderPayment) any {
	if status == "succeeded" || status == "late_succeeded" {
		return observed.CapturedAt
	}
	return nil
}

func (s *Payments) Due(ctx context.Context) (rows []payments.Attempt, err error) {
	err = s.db.SelectContext(ctx, &rows, `WITH due AS (
 SELECT id FROM payment_attempts WHERE (status IN ('creating','pending','waiting_for_capture') OR (status='manual_review' AND provider_id IS NOT NULL)) AND next_check_at<=clock_timestamp() AND (lease_until IS NULL OR lease_until<=clock_timestamp())
 ORDER BY next_check_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE payment_attempts SET lease_until=clock_timestamp()+interval '60 seconds',claim_generation=claim_generation+1
 WHERE id IN (SELECT id FROM due) RETURNING `+attemptCols)
	for i := range rows {
		rows[i].Leased = true
	}
	return rows, err
}
func (s *Payments) BeginRefund(ctx context.Context, order int64, key string, amount int64) (payments.Refund, error) {
	return s.beginRefund(ctx, 0, order, key, amount)
}

func (s *Payments) BeginOperatorRefund(ctx context.Context, operator, order int64, key string, amount int64) (payments.Refund, error) {
	if operator <= 0 {
		return payments.Refund{}, payments.ErrNotFound
	}
	return s.beginRefund(ctx, operator, order, key, amount)
}

func (s *Payments) beginRefund(ctx context.Context, operator, order int64, key string, amount int64) (r payments.Refund, err error) {
	err = s.transact(ctx, func(tx *sqlx.Tx) error {
		if operator != 0 {
			var current int64
			if err := tx.GetContext(ctx, &current, "SELECT user_id FROM payment_refund_operators WHERE user_id=$1 FOR SHARE", operator); err != nil {
				return paymentRead(err)
			}
		}
		_, err := lockPayableOrder(ctx, tx, order, 0)
		if err != nil {
			return err
		}
		var a payments.Attempt
		if err = tx.GetContext(ctx, &a, "SELECT "+attemptCols+" FROM payment_attempts WHERE order_id=$1 AND status IN ('succeeded','late_succeeded') FOR UPDATE", order); err != nil {
			return paymentRead(err)
		}
		existing := struct {
			Payment   string `db:"payment_id"`
			Requested *int64 `db:"requested_amount"`
		}{}
		err = tx.GetContext(ctx, &existing, "SELECT payment_id,requested_amount FROM payment_refunds WHERE id=$1", key)
		if err == nil {
			if existing.Payment != a.ID || existing.Requested == nil || *existing.Requested != amount {
				return payments.ErrConflict
			}
			if operator != 0 {
				var owner int64
				if err = tx.GetContext(ctx, &owner, "SELECT operator_id FROM payment_refund_operator_audit WHERE refund_id=$1", key); err != nil {
					return paymentRead(err)
				}
				if owner != operator {
					return payments.ErrNotFound
				}
			}
			return tx.GetContext(ctx, &r, "SELECT "+refundCols+" FROM payment_refunds r JOIN payment_attempts p ON p.id=r.payment_id WHERE r.id=$1", key)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		var remaining int64
		if err = tx.GetContext(ctx, &remaining, `SELECT p.amount_kopecks-COALESCE(SUM(r.amount_kopecks) FILTER (WHERE r.status<>'canceled'),0)::bigint
  FROM payment_attempts p LEFT JOIN payment_refunds r ON r.payment_id=p.id WHERE p.id=$1 GROUP BY p.id`, a.ID); err != nil {
			return err
		}
		requested := amount
		if amount == 0 {
			amount = remaining
		}
		if amount <= 0 || amount > remaining {
			return payments.ErrConflict
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO payment_refunds(id,payment_id,amount_kopecks,status,requested_amount,next_check_at)
  VALUES($1,$2,$3,'creating',$4,clock_timestamp()+interval '20 seconds')`, key, a.ID, amount, requested); err != nil {
			return err
		}
		if operator != 0 {
			if _, err = tx.ExecContext(ctx, "INSERT INTO payment_refund_operator_audit(refund_id,operator_id) VALUES($1,$2)", key, operator); err != nil {
				return err
			}
		}
		if err = recordPayment(ctx, tx, a.ID, &key, "operator_refund_requested"); err != nil {
			return err
		}
		return tx.GetContext(ctx, &r, "SELECT "+refundCols+" FROM payment_refunds r JOIN payment_attempts p ON p.id=r.payment_id WHERE r.id=$1", key)
	})
	return r, err
}

// Acknowledge a durable hint only for a locally known, nonterminal resource.
func (s *Payments) QueueNotification(ctx context.Context, id string, refund bool) error {
	table, statuses := "payment_attempts", "'pending','waiting_for_capture'"
	if refund {
		table, statuses = "payment_refunds", "'pending'"
	}
	_, err := s.db.ExecContext(ctx, "UPDATE "+table+`
 SET webhook_hint_at=clock_timestamp(),next_check_at=LEAST(next_check_at,clock_timestamp()+interval '5 seconds')
 WHERE provider_id=$1 AND status IN (`+statuses+`)
 AND (webhook_hint_at IS NULL OR webhook_hint_at<clock_timestamp()-interval '30 seconds')`, id)
	return err
}
func (s *Payments) ApplyRefund(ctx context.Context, r payments.Refund, p payments.ProviderRefund) error {
	return s.transact(ctx, func(tx *sqlx.Tx) error {
		var current payments.Refund
		if err := tx.GetContext(ctx, &current, "SELECT "+refundCols+" FROM payment_refunds r JOIN payment_attempts p ON p.id=r.payment_id WHERE r.id=$1 FOR UPDATE OF r", r.ID); err != nil {
			return err
		}
		if active, err := activeClaim(ctx, tx, "payment_refunds", r.ID, r.Claim, r.Leased); err != nil || !active {
			return err
		}
		if current.Amount != p.Amount || current.ProviderPaymentID != p.PaymentID || (current.ProviderID != "" && current.ProviderID != p.ID) {
			return payments.ErrProvider
		}
		if current.Status == "succeeded" || current.Status == "canceled" {
			return nil
		}
		if _, err := tx.ExecContext(ctx, `UPDATE payment_refunds SET provider_id=$2,status=$3,
  updated_at=clock_timestamp(),lease_until=NULL,claim_generation=claim_generation+1,next_check_at=clock_timestamp()+interval '15 seconds' WHERE id=$1`, r.ID, p.ID, p.Status); err != nil {
			return err
		}
		if current.Status == p.Status {
			return nil
		}
		return recordPayment(ctx, tx, r.PaymentID, &r.ID, "refund_"+p.Status)
	})
}
func (s *Payments) DueRefunds(ctx context.Context) (rows []payments.Refund, err error) {
	err = s.db.SelectContext(ctx, &rows, `WITH due AS (
 SELECT id FROM payment_refunds WHERE status IN ('creating','pending') AND next_check_at<=clock_timestamp() AND (lease_until IS NULL OR lease_until<=clock_timestamp())
 ORDER BY next_check_at,id LIMIT 1 FOR UPDATE SKIP LOCKED), claimed AS (
 UPDATE payment_refunds SET lease_until=clock_timestamp()+interval '60 seconds',claim_generation=claim_generation+1 WHERE id IN (SELECT id FROM due) RETURNING *)
 SELECT `+refundCols+" FROM claimed r JOIN payment_attempts p ON p.id=r.payment_id")
	for i := range rows {
		rows[i].Leased = true
	}
	return rows, err
}
func (s *Payments) Freeze(ctx context.Context, id string, refund bool, claim int64, leased bool) error {
	return s.transact(ctx, func(tx *sqlx.Tx) error {
		var p string
		var r *string
		var err error
		if refund {
			r = &id
			err = tx.GetContext(ctx, &p, `UPDATE payment_refunds SET status='manual_review',lease_until=NULL,claim_generation=claim_generation+1,updated_at=clock_timestamp()
   WHERE id=$1 AND status='creating' AND provider_id IS NULL AND claim_generation=$2 AND COALESCE(lease_until>clock_timestamp(),false)=$3 RETURNING payment_id`, id, claim, leased)
		} else {
			err = tx.GetContext(ctx, &p, `UPDATE payment_attempts SET status='manual_review',lease_until=NULL,claim_generation=claim_generation+1,updated_at=clock_timestamp()
   WHERE id=$1 AND status='creating' AND provider_id IS NULL AND claim_generation=$2 AND COALESCE(lease_until>clock_timestamp(),false)=$3 RETURNING id`, id, claim, leased)
		}
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		return recordPayment(ctx, tx, p, r, "manual_reconciliation_required")
	})
}
