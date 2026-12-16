package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"srez/internal/integration/bitrix24"
	"srez/internal/usecase"
)

// Each checkpoint commits separately. Never hold a transaction over HTTP.
func (q *CRMQueue) ClaimTrial(ctx context.Context, t bitrix24.Trial, slot int) (usecase.TrialAttempt, error) {
	var l usecase.TrialAttempt
	if slot < 1 || slot > 2 {
		return l, usecase.ErrConflict
	}
	l.Slot, l.Target = slot, t.Fingerprint()
	tx, err := q.db.BeginTxx(ctx, nil)
	if err != nil {
		return l, err
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `INSERT INTO crm_bitrix24_trial_target(brand_id,connection_id,account_id,target_hash)
 VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, t.Brand, t.Connection, t.Account, l.Target)
	if err != nil {
		return l, err
	}
	// A crash during the final request must never leave the slot claimable again.
	_, err = tx.ExecContext(ctx, `UPDATE crm_bitrix24_trial_slots SET state='review',reason='attempts_exhausted',lease_until=NULL,updated_at=clock_timestamp()
 WHERE slot=$1 AND target_hash=$2 AND state='running' AND attempts=5 AND lease_until<=clock_timestamp()`, slot, l.Target)
	if err != nil {
		return l, err
	}
	err = tx.QueryRowContext(ctx, `INSERT INTO crm_bitrix24_trial_slots AS d
 (slot,brand_id,connection_id,account_id,target_hash,state,attempts,lease_until)
 SELECT $1,brand_id,connection_id,account_id,target_hash,'running',1,clock_timestamp()+interval '120 seconds'
 FROM crm_bitrix24_trial_target WHERE target_hash=$2
 ON CONFLICT (slot) DO UPDATE SET state='running',attempts=d.attempts+1,
 lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp()
 WHERE d.target_hash=EXCLUDED.target_hash AND d.attempts<5 AND
 ((d.state='retry' AND d.next_at<=clock_timestamp()) OR (d.state='running' AND d.lease_until<=clock_timestamp()))
 RETURNING phase,coalesce(deal_id,0),attempts`, slot, l.Target).Scan(&l.Progress.Phase, &l.Progress.ID, &l.Attempt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return l, err
	}
	if e := tx.Commit(); e != nil {
		return l, e
	}
	if err != nil {
		return l, usecase.ErrConflict
	}
	return l, nil
}

const trialFence = ` WHERE slot=$1 AND target_hash=$2 AND attempts=$3 AND state='running'
 AND lease_until>clock_timestamp() AND phase=$4 AND coalesce(deal_id,0)=$5`

func (q *CRMQueue) trialRow(ctx context.Context, l usecase.TrialAttempt, stmt string, args ...any) error {
	params := []any{l.Slot, l.Target, l.Attempt, l.Progress.Phase, l.Progress.ID}
	var slot int
	err := q.db.QueryRowContext(ctx, stmt, append(params, args...)...).Scan(&slot)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrCRMLeaseLost
	}
	return err
}

func (q *CRMQueue) CheckTrialLease(ctx context.Context, l usecase.TrialAttempt) error {
	return q.trialRow(ctx, l, "SELECT slot FROM crm_bitrix24_trial_slots"+trialFence)
}

func (q *CRMQueue) SaveTrial(ctx context.Context, l usecase.TrialAttempt, p bitrix24.Progress) error {
	next := map[string]string{"search": "creating", "creating": "linked", "linked": "writing", "writing": "moving"}
	if next[l.Progress.Phase] != p.Phase || p.Phase == "" || (l.Progress.ID != 0 && p.ID != l.Progress.ID) {
		return usecase.ErrConflict
	}
	return q.trialRow(ctx, l, `UPDATE crm_bitrix24_trial_slots SET phase=$6,deal_id=nullif($7::bigint,0),updated_at=clock_timestamp()`+trialFence+" RETURNING slot", p.Phase, p.ID)
}

func (q *CRMQueue) FinishTrial(ctx context.Context, l usecase.TrialAttempt, state, reason string, delay time.Duration) error {
	return q.trialRow(ctx, l, `UPDATE crm_bitrix24_trial_slots SET state=$6,reason=$7,lease_until=NULL,
 next_at=clock_timestamp()+$8*interval '1 millisecond',updated_at=clock_timestamp()`+trialFence+" RETURNING slot", state, reason, delay.Milliseconds())
}
