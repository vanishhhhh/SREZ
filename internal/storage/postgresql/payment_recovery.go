package postgresql

import (
	"context"
	"database/sql"
	"errors"

	"github.com/jmoiron/sqlx"
	"srez/internal/payments"
)

func (s *Payments) RequestRecovery(ctx context.Context, attempt, candidate string) error {
	_, err := s.db.ExecContext(ctx, "SELECT request_sandbox_payment_recovery($1,$2)", attempt, candidate)
	return err
}

func (s *Payments) ClaimRecovery(ctx context.Context) (request *payments.RecoveryRequest, err error) {
	var r payments.RecoveryRequest
	err = s.transact(ctx, func(tx *sqlx.Tx) error {
		if err := tx.GetContext(ctx, &r, `
 WITH due AS (
   SELECT id FROM sandbox_payment_recovery_requests WHERE result IS NULL
    AND (lease_until IS NULL OR lease_until<=clock_timestamp())
   ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
 )
 UPDATE sandbox_payment_recovery_requests q
 SET claim=claim+1,lease_until=clock_timestamp()+interval '60 seconds'
 FROM due WHERE q.id=due.id RETURNING q.id,q.claim,q.payment_id,q.candidate`); err != nil {
			return err
		}
		return nil
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	err = s.db.GetContext(ctx, &r.Attempt, "SELECT "+attemptCols+" FROM payment_attempts WHERE id=$1", r.PaymentID)
	return &r, err
}

// Only the application runtime can complete a request. The operator's
// PostgreSQL role can enqueue an identity candidate but cannot bind evidence.
func (s *Payments) FinishRecovery(ctx context.Context, r payments.RecoveryRequest, proof *payments.ProviderPayment) error {
	return s.transact(ctx, func(tx *sqlx.Tx) error {
		var operator string
		var candidate string
		if err := tx.QueryRowxContext(ctx, `
 SELECT operator_login,candidate FROM sandbox_payment_recovery_requests
 WHERE id=$1 AND claim=$2 AND payment_id=$3 AND result IS NULL
   AND lease_until>clock_timestamp() FOR UPDATE`, r.ID, r.Claim, r.PaymentID).Scan(&operator, &candidate); err != nil {
			return paymentRead(err)
		}
		result := "rejected"
		if proof != nil && proof.ID == candidate {
			var permitted bool
			if err := tx.GetContext(ctx, &permitted, `
 SELECT EXISTS(SELECT 1 FROM pg_roles actor, pg_roles recovery
 WHERE actor.rolname=$1 AND actor.rolcanlogin AND NOT actor.rolsuper
   AND recovery.rolname='srez_payment_recovery' AND NOT recovery.rolcanlogin
   AND pg_has_role(actor.oid,recovery.oid,'MEMBER'))`, operator); err != nil {
				return err
			}
			if permitted {
				bound, err := s.bindRecovery(ctx, tx, r.Attempt, *proof, operator)
				if err != nil {
					return err
				}
				if bound {
					result = "verified"
				}
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE sandbox_payment_recovery_requests
 SET result=$2,completed_at=clock_timestamp(),lease_until=NULL WHERE id=$1`, r.ID, result)
		return err
	})
}

func (s *Payments) bindRecovery(ctx context.Context, tx *sqlx.Tx, a payments.Attempt, p payments.ProviderPayment, operator string) (bool, error) {
	if _, err := lockPayableOrder(ctx, tx, a.OrderID, 0); err != nil {
		return false, err
	}
	result, err := tx.ExecContext(ctx, `
 UPDATE payment_attempts SET provider_id=$4,next_check_at=clock_timestamp(),
     claim_generation=claim_generation+1,updated_at=clock_timestamp()
 WHERE id=$1 AND order_id=$2 AND amount_kopecks=$3 AND claim_generation=$5
 AND status='manual_review' AND provider_id IS NULL AND test
 AND (lease_until IS NULL OR lease_until<=clock_timestamp())`,
		a.ID, a.OrderID, a.Amount, p.ID, a.Claim)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	if err != nil || count != 1 {
		return false, err
	}
	_, err = tx.ExecContext(ctx, `
 INSERT INTO payment_recovery_audit(payment_id,provider_id,operator_login,merchant_id,order_id,amount_kopecks,provider_status)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, a.ID, p.ID, operator, p.ShopID, a.OrderID, a.Amount, p.Status)
	if err != nil {
		return false, err
	}
	return true, recordPayment(ctx, tx, a.ID, nil, "provider_identity_recovered")
}
