package postgresql

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"time"

	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
	"srez/internal/usecase"
)

type SimulatorWorker struct {
	Queue *CRMExportQueue
	CRM   *usecase.CRM
}

func (w SimulatorWorker) Run(ctx context.Context, failed func()) {
	for ctx.Err() == nil {
		for _, b := range w.Queue.Brands {
			sub, cancel := context.WithTimeout(ctx, 20*time.Second)
			err := w.Once(sub, b)
			cancel()
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				failed()
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}
}

func (w SimulatorWorker) Once(ctx context.Context, b int64) error {
	q := w.Queue
	if !slices.Contains(q.Brands, b) || !w.CRM.PortalEnabled(b) {
		return sql.ErrNoRows
	}
	var id, attempt int64
	var p bitrix24.Progress
	err := q.DB.QueryRowContext(ctx, `
 WITH pick AS (SELECT d.export_id`+exportRoute+`
 JOIN crm_order_exports e ON e.route_id=r.id
 JOIN crm_simulated_deliveries d ON d.export_id=e.id
 WHERE r.environment=$1 AND r.brand_id=$2 AND r.stopped_at IS NULL AND r.simulator_work_stage IS NOT NULL
 AND d.state IN ('pending','retry','running') AND d.next_at<=now() AND (d.lease_until IS NULL OR d.lease_until<=now())
 ORDER BY d.next_at,d.export_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED)
 UPDATE crm_simulated_deliveries d SET state='running',attempts=attempts+1,lease_until=clock_timestamp()+interval '60 seconds'
 FROM pick WHERE d.export_id=pick.export_id RETURNING d.export_id,d.attempts,d.phase,coalesce(d.deal_id,0)`, q.Environment, b).Scan(&id, &attempt, &p.Phase, &p.ID)
	if err != nil {
		return err
	}
	const target = `WITH target AS (
 SELECT e.* FROM crm_order_exports e JOIN crm_simulated_deliveries d ON d.export_id=e.id
 WHERE e.environment=$1 AND e.brand_id=$2 AND e.id=$3 AND e.state='preview' AND d.attempts=$4
 AND d.state='running' AND d.lease_until>clock_timestamp()` + exportPayload + `
 ) SELECT t.preview,r.simulator_work_stage,c.id,c.config_generation,c.credential_generation,k.envelope_version,k.algorithm,k.key_id,k.nonce,k.ciphertext
 ` + exportRoute + `
 JOIN target t ON t.route_id=r.id JOIN payload p ON p.body=t.preview
 JOIN crm_provider_accounts a ON (a.brand_id,a.provider,a.id)=(r.brand_id,r.provider,r.account_id)
 JOIN crm_credentials k ON (k.brand_id,k.connection_id,k.provider,k.generation)=(c.brand_id,c.id,c.provider,c.credential_generation)
 WHERE a.verified_domain='pilot.bitrix24.invalid' AND r.simulator_work_stage IS NOT NULL`
	var raw []byte
	var stage string
	var config int64
	var scope integration.CredentialScope
	scope.BrandID = b
	scope.Provider = integration.Bitrix24
	var k integration.CredentialEnvelope
	load := func() error {
		return q.DB.QueryRowContext(ctx, target, q.Environment, b, id, attempt).Scan(&raw, &stage, &scope.ConnectionID, &config, &scope.Generation, &k.Version, &k.Algorithm, &k.KeyID, &k.Nonce, &k.Ciphertext)
	}
	const fence = ` WHERE export_id=$1 AND attempts=$2 AND lease_until>clock_timestamp() AND state='running' RETURNING export_id`
	reason, state, delay := "ineligible", "review", 0
	if attempt > 5 {
		reason = "attempts_exhausted"
	} else if err = load(); err == nil {
		original, generation := scope, config
		validate := func() error {
			if err := load(); err != nil {
				return err
			}
			if scope != original || config != generation {
				return usecase.ErrCRMLeaseLost
			}
			return nil
		}
		save := func(next bitrix24.Progress) error {
			// Retain the acknowledged ID even when eligibility changed in flight.
			if next.Phase != "linked" {
				if err := validate(); err != nil {
					return err
				}
			}
			var saved int64
			return q.DB.QueryRowContext(ctx, `UPDATE crm_simulated_deliveries SET phase=$3,deal_id=nullif($4::bigint,0)`+fence, id, attempt, next.Phase, next.ID).Scan(&saved)
		}
		var snapshot bitrix24.Snapshot
		if err = json.Unmarshal(raw, &snapshot); err != nil {
			return err
		}
		// Check again after committing intent and before dispatch. No database
		// lock or transaction is held across a provider request.
		gated := integration.WithRequestGate(ctx, func(context.Context, integration.AccountID) (func(time.Duration), error) {
			return nil, validate()
		})
		reason, err = w.CRM.SimulateDeal(gated, scope, k, snapshot, stage, p, save)
		if err == nil && reason == "verified" {
			if err = validate(); err == nil {
				state = "done"
			}
		}
		if err != nil {
			var cause *integration.Error
			if errors.Is(err, sql.ErrNoRows) {
				reason = "ineligible"
			} else if errors.Is(err, usecase.ErrCRMLeaseLost) {
				reason = "connection_changed"
			} else if !errors.As(err, &cause) {
				return err
			} else if cause.Code == integration.ProviderUnavailable || cause.Code == integration.RateLimited || cause.Code == integration.RequestTimeout || cause.Code == integration.InvalidResponse {
				if attempt < 5 {
					state = "retry"
					delay = max(5<<attempt+rand.IntN(10), int(cause.RetryAfter.Seconds()))
				}
			} else {
				reason = string(cause.Code)
			}
		}
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return q.DB.QueryRowContext(ctx, `UPDATE crm_simulated_deliveries SET state=$3,
 reason=CASE WHEN $4::text='ineligible' AND EXISTS (
   SELECT FROM crm_order_exports e WHERE e.id=$1 AND `+exportRefund+`
 ) THEN 'refund' ELSE $4 END,
 lease_until=NULL,next_at=clock_timestamp()+$5*interval '1 second'`+fence, id, attempt, state, reason, delay).Scan(&id)
}

func (t *crmTx) Simulations(ctx context.Context, env string, account integration.AccountID) ([]usecase.SimulationStatus, error) {
	var rows []usecase.SimulationStatus
	// A rejected preview never creates a delivery row. Keep its reason visible.
	err := t.tx.SelectContext(ctx, &rows, `SELECT e.brand_order_id,coalesce(d.deal_id,0) deal_id,
 coalesce(d.state,e.state) state,coalesce(d.reason,e.reconciliation_result) reason,
 coalesce(to_char(d.next_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS'),'') AS next
 FROM crm_order_exports e LEFT JOIN crm_simulated_deliveries d ON d.export_id=e.id
 WHERE e.brand_id=$1 AND e.environment=$2 AND e.account_id=$3 AND e.provider='bitrix24'
 AND (d.export_id IS NOT NULL OR e.state='review') ORDER BY e.id DESC LIMIT 20`, t.brandID, env, account)
	return rows, err
}
