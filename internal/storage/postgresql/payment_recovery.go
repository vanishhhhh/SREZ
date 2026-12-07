package postgresql

import (
	"context"

	"github.com/jmoiron/sqlx"
	"srez/internal/payments"
)

// RecoveryAttempt is restricted to individually authorized PostgreSQL logins.
// The grant is provisioned explicitly on an isolated sandbox database.
func (s *Payments) RecoveryAttempt(ctx context.Context, id string) (attempt payments.Attempt, err error) {
	err = s.transact(ctx, func(tx *sqlx.Tx) error {
		if _, err := recoveryOperator(ctx, tx); err != nil {
			return err
		}
		return paymentRead(tx.GetContext(ctx, &attempt, "SELECT "+attemptCols+" FROM payment_attempts WHERE id=$1 AND status='manual_review' AND provider_id IS NULL", id))
	})
	return attempt, err
}

func recoveryOperator(ctx context.Context, tx *sqlx.Tx) (string, error) {
	var login string
	err := tx.GetContext(ctx, &login, `
 SELECT session_user::text FROM pg_roles actor, pg_roles recovery
 WHERE actor.rolname=session_user AND NOT actor.rolsuper
 AND recovery.rolname='srez_payment_recovery' AND NOT recovery.rolcanlogin
 AND pg_has_role(actor.oid,recovery.oid,'MEMBER')
 AND (current_database()='srez_payments_sandbox' OR
      EXISTS (SELECT 1 FROM deployment_mode WHERE singleton AND demo))`)
	return login, paymentRead(err)
}

func (s *Payments) BindRecovery(ctx context.Context, a payments.Attempt, p payments.ProviderPayment) error {
	return s.transact(ctx, func(tx *sqlx.Tx) error {
		operator, err := recoveryOperator(ctx, tx)
		if err != nil {
			return err
		}
		if _, err = lockPayableOrder(ctx, tx, a.OrderID, 0); err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `
 UPDATE payment_attempts SET provider_id=$4, next_check_at=clock_timestamp(),
     claim_generation=claim_generation+1, updated_at=clock_timestamp()
 WHERE id=$1 AND order_id=$2 AND amount_kopecks=$3 AND claim_generation=$5
 AND status='manual_review' AND provider_id IS NULL AND test
 AND (lease_until IS NULL OR lease_until<=clock_timestamp())`,
			a.ID, a.OrderID, a.Amount, p.ID, a.Claim)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count != 1 {
			return payments.ErrConflict
		}
		_, err = tx.ExecContext(ctx, `
 INSERT INTO payment_recovery_audit(payment_id,provider_id,operator_login,merchant_id,order_id,amount_kopecks,provider_status)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, a.ID, p.ID, operator, p.ShopID, a.OrderID, a.Amount, p.Status)
		if err != nil {
			return err
		}
		return recordPayment(ctx, tx, a.ID, nil, "provider_identity_recovered")
	})
}
