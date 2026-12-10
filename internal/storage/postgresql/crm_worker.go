package postgresql

import (
	"context"
	"database/sql"
	"errors"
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
            AND m.role='owner' AND m.status='active' AND c.state='active'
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

// A short database lease covers one HTTP request, including body decoding.
// Its expiry exceeds the adapter's 12-second timeout and the DB guard deadline.
// No database connection or transaction stays open while the provider responds.
// The first request for an unknown account uses one shared slot per provider.
func (q *CRMQueue) AcquireProviderSlot(ctx context.Context, provider integration.ProviderID, account integration.AccountID, holder string) (func(time.Duration), error) {
	for {
		slotCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		var acquired bool
		err := q.db.GetContext(slotCtx, &acquired, `INSERT INTO crm_provider_quota (provider,quota_key,next_at,holder,hold_until)
            VALUES ($1,COALESCE(NULLIF($2,'')::uuid::text,'unverified'),clock_timestamp()+INTERVAL '300 milliseconds',$3,clock_timestamp()+INTERVAL '24 seconds')
            ON CONFLICT (provider,quota_key) DO UPDATE SET
                next_at=clock_timestamp()+INTERVAL '300 milliseconds',holder=EXCLUDED.holder,
                hold_until=clock_timestamp()+INTERVAL '24 seconds'
            WHERE crm_provider_quota.next_at<=clock_timestamp()
                AND (crm_provider_quota.hold_until IS NULL OR crm_provider_quota.hold_until<=clock_timestamp())
            RETURNING true`, provider, account, holder)
		cancel()
		switch {
		case err == nil:
			return func(cooldown time.Duration) {
				releaseCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
				defer stop()
				_, _ = q.db.ExecContext(releaseCtx, `UPDATE crm_provider_quota SET holder=NULL,hold_until=NULL,
                    next_at=GREATEST(next_at,clock_timestamp()+$4*INTERVAL '1 millisecond')
                    WHERE provider=$1 AND quota_key=COALESCE(NULLIF($2,'')::uuid::text,'unverified') AND holder=$3`, provider, account, holder,
					crmDelayMillis(min(time.Hour, cooldown)))
			}, nil
		case !errors.Is(err, sql.ErrNoRows):
			return nil, err
		}
		timer := time.NewTimer(250 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
}
