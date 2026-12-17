package postgresql

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	"srez/internal/integration"
	"srez/internal/usecase"
)

func (q *CRMQueue) Guard(ctx context.Context, lease CRMJob) error {
	if lease.LeaseOwner == nil || lease.Fence <= 0 {
		return ErrCRMLeaseLost
	}
	var authorized bool
	err := q.db.GetContext(ctx, &authorized, `SELECT EXISTS (
        SELECT 1 FROM crm_jobs j
        JOIN crm_connections c ON (c.brand_id,c.id)=(j.brand_id,j.connection_id)
        JOIN brand_memberships m ON (m.brand_id,m.user_id)=(j.brand_id,j.requested_by)
        JOIN crm_credentials k ON (k.brand_id,k.connection_id,k.provider,k.generation)=
            (c.brand_id,c.id,c.provider,c.credential_generation)
        WHERE `+crmJobScope+` AND j.state='running' AND j.fence=$4 AND j.lease_owner=$5
            AND j.requested_by=$6 AND j.config_generation=$7 AND j.credential_generation=$8
            AND j.lease_until>clock_timestamp() AND j.deadline_at>clock_timestamp()
            AND m.role='owner' AND m.status='active' AND c.state='active' AND c.provider='moysklad'
            AND (c.config_generation,c.credential_generation)=(j.config_generation,j.credential_generation))`,
		lease.BrandID, lease.ConnectionID, lease.ID, lease.Fence, *lease.LeaseOwner,
		lease.RequestedBy, lease.ConfigGeneration, lease.CredentialGeneration)
	if err != nil {
		return err
	}
	if !authorized {
		return ErrCRMLeaseLost
	}
	return nil
}

func (q *CRMQueue) ListJobs(ctx context.Context, actor, brand, connection, before int64) (jobs []CRMJob, err error) {
	jobs = make([]CRMJob, 0)
	err = q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		if _, err := t.Connection(ctx, connection); err != nil {
			return err
		}
		return t.tx.SelectContext(ctx, &jobs, `SELECT `+crmJobColumns+` FROM crm_jobs j
            WHERE j.brand_id=$1 AND j.connection_id=$2 AND ($3=0 OR j.id<$3)
            ORDER BY j.id DESC LIMIT $4`, brand, connection, before, usecase.CRMListSize)
	})
	return
}

func crmDelayMillis(delay time.Duration) int64 {
	milliseconds := delay.Milliseconds()
	if delay%time.Millisecond > 0 {
		milliseconds++
	}
	return milliseconds
}

// The unverified row is the admission lock for this provider. Only the short
// transaction takes this lock. HTTP and waiting never hold a DB connection.
func (q *CRMQueue) tryProviderSlot(ctx context.Context, provider integration.ProviderID, account integration.AccountID, holder string) (bool, error) {
	tx, err := q.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `INSERT INTO crm_provider_quota (provider,quota_key,next_at)
        VALUES ($1,'unverified',clock_timestamp()) ON CONFLICT DO NOTHING`, provider); err != nil {
		return false, err
	}
	var key string
	if err = tx.GetContext(ctx, &key, `SELECT COALESCE(NULLIF($2,'')::uuid::text,quota_key)
        FROM crm_provider_quota WHERE provider=$1 AND quota_key='unverified' FOR UPDATE`, provider, account); err != nil {
		return false, err
	}

	// Use a fresh READ COMMITTED snapshot after acquiring the lock. A new
	// bearer may belong to any account, including one currently cooling down.
	var busy bool
	if err = tx.GetContext(ctx, &busy, `SELECT EXISTS (SELECT 1 FROM crm_provider_quota
        WHERE provider=$1 AND ($2='unverified' OR quota_key IN ('unverified',$2))
        AND (next_at>clock_timestamp() OR hold_until>clock_timestamp()))`, provider, key); err != nil || busy {
		return false, err
	}

	// Write the worst case BEFORE dispatch. A crash or lost UPDATE leaves
	// the whole response window plus the longest supported pause in force.
	reserve := integration.ProviderRequestWindow + integration.MaxProviderCooldown
	if _, err = tx.ExecContext(ctx, `INSERT INTO crm_provider_quota (provider,quota_key,next_at,holder,hold_until)
        VALUES ($1,$2,clock_timestamp(),$3,clock_timestamp()+$4*INTERVAL '1 millisecond')
        ON CONFLICT (provider,quota_key) DO UPDATE SET holder=EXCLUDED.holder,hold_until=EXCLUDED.hold_until`,
		provider, key, holder, crmDelayMillis(reserve)); err != nil {
		return false, err
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

func (q *CRMQueue) AcquireProviderSlot(ctx context.Context, provider integration.ProviderID, account integration.AccountID, holder string) (func(time.Duration), error) {
	for {
		slotCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		acquired, err := q.tryProviderSlot(slotCtx, provider, account, holder)
		cancel()
		if err != nil {
			return nil, err
		}
		if acquired {
			return func(cooldown time.Duration) {
				q.releaseProviderSlot(context.WithoutCancel(ctx), provider, account, holder, cooldown)
			}, nil
		}
		timer := time.NewTimer(100 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
}

func (q *CRMQueue) releaseProviderSlot(ctx context.Context, provider integration.ProviderID, account integration.AccountID, holder string, cooldown time.Duration) {
	// At most nine calls of weight five per three seconds, including the
	// transition from anonymous to identified requests. Pace from completion.
	delay := crmDelayMillis(max(350*time.Millisecond, cooldown))
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			time.Sleep(time.Duration(attempt) * 50 * time.Millisecond)
		}
		writeCtx, cancel := context.WithTimeout(ctx, 600*time.Millisecond)
		result, err := q.db.ExecContext(writeCtx, `UPDATE crm_provider_quota SET holder=NULL,hold_until=NULL,
            next_at=GREATEST(next_at,clock_timestamp()+$4*INTERVAL '1 millisecond')
            WHERE provider=$1 AND quota_key=COALESCE(NULLIF($2,'')::uuid::text,'unverified') AND holder=$3 AND hold_until>clock_timestamp()`,
			provider, account, holder, delay)
		cancel()
		if err != nil {
			continue
		}
		rows, err := result.RowsAffected()
		if err != nil {
			continue
		}
		if rows != 1 {
			slog.Warn("CRM quota release did not match current holder")
		}
		return
	}
	slog.Error("CRM quota release could not be confirmed after three attempts")
}
