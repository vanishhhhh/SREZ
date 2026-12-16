package postgresql

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"regexp"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/integration"
	"srez/internal/usecase"
)

const (
	crmLeaseSeconds       = 30
	crmGlobalWorkerLimit  = 2
	crmClaimLockNamespace = 0x5352455a // SREZ
	crmClaimLockKey       = 0x43524d   // CRM
)

var ErrCRMLeaseLost = usecase.ErrCRMLeaseLost
var crmQueueKey = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

type CRMJob = usecase.CRMJob

type CRMQueue struct {
	db  *sqlx.DB
	crm *CRM
}

func NewCRMQueue(db *sqlx.DB) *CRMQueue {
	return &CRMQueue{db: db, crm: NewCRM(db)}
}

const crmJobColumns = `j.brand_id,j.connection_id,j.id,j.requested_by,j.state,j.config_generation,j.credential_generation,
    j.attempts,j.max_attempts,j.fence,j.created_at,j.available_at,j.deadline_at,j.lease_owner,j.lease_until,j.finished_at,j.diagnostic`

const crmJobScope = `j.brand_id=$1 AND j.connection_id=$2 AND j.id=$3`

// Enqueue takes a SHA-256 fingerprint of the caller's canonical preview request.
func (q *CRMQueue) Enqueue(ctx context.Context, actor, brand, connection int64, key string, fingerprint [32]byte) (CRMJob, error) {
	return q.enqueue(ctx, actor, brand, connection, key, fingerprint, false)
}

func (q *CRMQueue) EnqueueManual(ctx context.Context, actor, brand, connection int64, key string, fingerprint [32]byte) (CRMJob, error) {
	return q.enqueue(ctx, actor, brand, connection, key, fingerprint, true)
}

func (q *CRMQueue) enqueue(ctx context.Context, actor, brand, connection int64, key string, fingerprint [32]byte, manual bool) (job CRMJob, err error) {
	if !crmQueueKey.MatchString(key) {
		return job, entities.ErrInvalidValue
	}
	err = q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		c, err := t.Connection(ctx, connection)
		if err != nil {
			return err
		}
		if c.Provider != integration.MoySklad {
			return usecase.ErrResourceHidden
		}
		var previous struct {
			CRMJob
			Fingerprint []byte `db:"request_hash"`
		}
		err = t.tx.GetContext(ctx, &previous, `SELECT `+crmJobColumns+`,j.request_hash FROM crm_jobs j
            WHERE j.brand_id=$1 AND j.connection_id=$2 AND j.operation='preview' AND j.idempotency_key=$3`,
			brand, connection, key)
		if err == nil {
			if !bytes.Equal(previous.Fingerprint, fingerprint[:]) {
				return usecase.ErrConflict
			}
			job = previous.CRMJob
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if c.State != usecase.CRMActive {
			return usecase.ErrConflict
		}
		if manual {
			var active, tooSoon bool
			if err := t.tx.QueryRowxContext(ctx, `SELECT
                EXISTS(SELECT 1 FROM crm_jobs WHERE brand_id=$1 AND connection_id=$2 AND state IN ('pending','running','retrying')),
                EXISTS(SELECT 1 FROM crm_jobs WHERE brand_id=$1 AND
                    (created_at>clock_timestamp()-INTERVAL '2 seconds'
                    OR (connection_id=$2 AND created_at>clock_timestamp()-INTERVAL '20 seconds')))`, brand, connection).Scan(&active, &tooSoon); err != nil {
				return err
			}
			if active {
				return usecase.ErrConflict
			}
			if tooSoon {
				return usecase.ErrCRMRateLimited
			}
		}
		return t.tx.GetContext(ctx, &job, `INSERT INTO crm_jobs AS j
            (brand_id,connection_id,requested_by,operation,idempotency_key,request_hash,config_generation,credential_generation)
            VALUES ($1,$2,$3,'preview',$4,$5,$6,$7) RETURNING `+crmJobColumns,
			brand, connection, actor, key, fingerprint[:], c.ConfigGeneration, c.CredentialGeneration)
	})
	return
}

func (q *CRMQueue) Get(ctx context.Context, actor, brand, connection, id int64) (job CRMJob, err error) {
	err = q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		return crmJobLookup(t.tx.GetContext(ctx, &job, `SELECT `+crmJobColumns+` FROM crm_jobs j WHERE `+crmJobScope, brand, connection, id))
	})
	return
}

func (q *CRMQueue) Cancel(ctx context.Context, actor, brand, connection, id int64) (job CRMJob, err error) {
	err = q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		if _, err := t.Connection(ctx, connection); err != nil {
			return err
		}
		err := t.tx.GetContext(ctx, &job, `UPDATE crm_jobs j
            SET state='cancelled',lease_owner=NULL,lease_until=NULL,finished_at=clock_timestamp()
            WHERE `+crmJobScope+` AND j.state IN ('pending','retrying','running') RETURNING `+crmJobColumns,
			brand, connection, id)
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err = t.tx.GetContext(ctx, &job, `SELECT `+crmJobColumns+` FROM crm_jobs j WHERE `+crmJobScope, brand, connection, id); err != nil {
			return crmJobLookup(err)
		}
		if job.State != "cancelled" {
			return usecase.ErrConflict
		}
		return nil
	})
	return
}

func crmJobLookup(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrResourceHidden
	}
	return err
}

// Claim coordinates capacity before locking a pending job. Recover locks job
// rows only. Authorized writes lock brand, membership, connection and job.
func (q *CRMQueue) Claim(ctx context.Context, worker string) (CRMJob, bool, error) {
	return q.ClaimForBrands(ctx, worker, nil)
}

func (q *CRMQueue) ClaimForBrands(ctx context.Context, worker string, brands []int64) (CRMJob, bool, error) {
	var job CRMJob
	if !crmQueueKey.MatchString(worker) {
		return job, false, entities.ErrInvalidValue
	}
	// Serialize only the capacity check and claim, never provider I/O.
	// READ COMMITTED gives the count a fresh snapshot after taking the lock.
	tx, err := q.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return job, false, err
	}
	defer tx.Rollback()
	var locked bool
	err = tx.GetContext(ctx, &locked, `SELECT pg_try_advisory_xact_lock($1::int,$2::int)`, crmClaimLockNamespace, crmClaimLockKey)
	if err != nil || !locked {
		return job, false, err
	}
	var running int
	err = tx.GetContext(ctx, &running, `SELECT count(*) FROM (
        SELECT 1 FROM crm_jobs WHERE state='running' AND lease_until>clock_timestamp() LIMIT $1
    ) active`, crmGlobalWorkerLimit)
	if err != nil || running >= crmGlobalWorkerLimit {
		return job, false, err
	}

	err = tx.GetContext(ctx, &job, `WITH candidate AS (
        SELECT j.brand_id,j.connection_id,j.id FROM crm_jobs j
        JOIN crm_connections c ON (c.brand_id,c.id)=(j.brand_id,j.connection_id)
        JOIN brand_memberships m ON (m.brand_id,m.user_id)=(j.brand_id,j.requested_by)
        WHERE j.state IN ('pending','retrying') AND j.available_at<=clock_timestamp()
            AND ($3::bigint[] IS NULL OR j.brand_id=ANY($3))
            AND j.deadline_at>clock_timestamp() AND j.attempts<j.max_attempts
            AND c.provider='moysklad' AND c.state='active' AND c.config_generation=j.config_generation
            AND c.credential_generation=j.credential_generation AND m.role='owner' AND m.status='active'
        ORDER BY j.available_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1
    )
    UPDATE crm_jobs j SET state='running',attempts=j.attempts+1,fence=j.fence+1,diagnostic='',
        lease_owner=$1,lease_until=LEAST(j.deadline_at,clock_timestamp()+$2*INTERVAL '1 second')
    FROM candidate p WHERE (j.brand_id,j.connection_id,j.id)=(p.brand_id,p.connection_id,p.id)
        AND j.deadline_at>clock_timestamp() AND j.state IN ('pending','retrying')
    RETURNING `+crmJobColumns, worker, crmLeaseSeconds, pq.Array(brands))
	if errors.Is(err, sql.ErrNoRows) {
		return job, false, nil
	}
	if err != nil {
		return job, false, err
	}
	err = tx.Commit()
	return job, err == nil, err
}

const crmRetryDelay = `LEAST(300.0,power(2.0,j.attempts-1)*(0.5+random()))*INTERVAL '1 second'`

// Recover sweeps a bounded batch of expired leases and job deadlines. The next
// claim increments the fence. Until then, the recovered row has no lease.
func (q *CRMQueue) Recover(ctx context.Context) (int64, error) {
	return q.RecoverForBrands(ctx, nil)
}

func (q *CRMQueue) RecoverForBrands(ctx context.Context, brands []int64) (int64, error) {
	res, err := q.db.ExecContext(ctx, `WITH expired AS (
        SELECT j.brand_id,j.connection_id,j.id,j.state,j.attempts,j.max_attempts,j.deadline_at,
            m.user_id IS NOT NULL AND c.provider='moysklad' AND c.state='active' AND
                (c.config_generation,c.credential_generation)=(j.config_generation,j.credential_generation) AS authorized,
            clock_timestamp()+`+crmRetryDelay+` AS retry_at
        FROM crm_jobs j JOIN crm_connections c ON (c.brand_id,c.id)=(j.brand_id,j.connection_id)
        LEFT JOIN brand_memberships m
            ON (m.brand_id,m.user_id)=(j.brand_id,j.requested_by) AND m.role='owner' AND m.status='active'
        WHERE j.state IN ('pending','retrying','running') AND ($1::bigint[] IS NULL OR j.brand_id=ANY($1)) AND
            (m.user_id IS NULL OR c.provider<>'moysklad' OR c.state<>'active'
                OR (c.config_generation,c.credential_generation)<>(j.config_generation,j.credential_generation)
                OR (j.state='running' AND j.lease_until<=clock_timestamp())
                OR (j.state IN ('pending','retrying') AND j.deadline_at<=clock_timestamp()))
        ORDER BY COALESCE(j.lease_until,j.deadline_at),j.id FOR UPDATE OF j SKIP LOCKED LIMIT 100
    ), decisions AS (
        SELECT e.*,e.authorized AND e.state='running' AND e.attempts<e.max_attempts AND e.retry_at<e.deadline_at AS retry
        FROM expired e
    )
    UPDATE crm_jobs j SET state=CASE WHEN NOT d.authorized THEN 'cancelled' WHEN d.retry THEN 'retrying' ELSE 'failed' END,
        diagnostic=CASE WHEN NOT d.authorized THEN 'cancelled' ELSE 'lease_expired' END,
        lease_owner=NULL,lease_until=NULL,available_at=CASE WHEN d.retry THEN d.retry_at ELSE j.available_at END,
        finished_at=CASE WHEN d.retry THEN NULL ELSE clock_timestamp() END
    FROM decisions d WHERE (j.brand_id,j.connection_id,j.id)=(d.brand_id,d.connection_id,d.id)`, pq.Array(brands))
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (q *CRMQueue) Renew(ctx context.Context, lease CRMJob) (CRMJob, error) {
	return q.updateLease(ctx, lease, "renew", "", 0, nil)
}

// Complete commits a normalized snapshot in the same transaction as the
// fenced terminal transition. The writer must use only the supplied transaction.
func (q *CRMQueue) Complete(ctx context.Context, lease CRMJob, write func(context.Context, sqlx.ExtContext, CRMJob) error) (CRMJob, error) {
	if write == nil {
		return CRMJob{}, entities.ErrInvalidValue
	}
	return q.updateLease(ctx, lease, "succeeded", "", 0, write)
}

func (q *CRMQueue) Fail(ctx context.Context, lease CRMJob) (CRMJob, error) {
	return q.updateLease(ctx, lease, "failed", "", 0, nil)
}

// Retry combines the provider's minimum delay with local jitter. A delay
// outside the attempt or deadline budget ends the job.
func (q *CRMQueue) Retry(ctx context.Context, lease CRMJob, retryAfter time.Duration) (CRMJob, error) {
	if retryAfter < 0 {
		return CRMJob{}, entities.ErrInvalidValue
	}
	return q.updateLease(ctx, lease, "retry", "", retryAfter, nil)
}

func (q *CRMQueue) FinishAttempt(ctx context.Context, lease CRMJob, diagnostic string, retry bool, delay time.Duration) (CRMJob, error) {
	action := "failed"
	if retry {
		action = "retry"
	}
	return q.updateLease(ctx, lease, action, diagnostic, max(delay, 0), nil)
}

func (q *CRMQueue) updateLease(ctx context.Context, lease CRMJob, action, diagnostic string, retryAfter time.Duration, write func(context.Context, sqlx.ExtContext, CRMJob) error) (job CRMJob, err error) {
	if lease.LeaseOwner == nil || lease.Fence <= 0 {
		return job, ErrCRMLeaseLost
	}
	err = q.crm.WithinCRMBrand(ctx, lease.BrandID, lease.RequestedBy, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		c, err := t.Connection(ctx, lease.ConnectionID)
		if err != nil {
			return err
		}
		if c.Provider != integration.MoySklad || c.State != usecase.CRMActive || c.ConfigGeneration != lease.ConfigGeneration ||
			c.CredentialGeneration != lease.CredentialGeneration {
			return ErrCRMLeaseLost
		}
		var expires *time.Time
		err = t.tx.GetContext(ctx, &expires, `SELECT j.lease_until FROM crm_jobs j WHERE `+crmJobScope+` FOR UPDATE`,
			lease.BrandID, lease.ConnectionID, lease.ID)
		if err != nil {
			return err
		}
		if action == "renew" {
			// A claim must see this renewal after commit, even if the
			// previous lease expires while the renewal is uncommitted.
			if _, err := t.tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock_shared($1::int,$2::int)`,
				crmClaimLockNamespace, crmClaimLockKey); err != nil {
				return err
			}
		}
		err = t.tx.GetContext(ctx, &job, `WITH retry AS (
            SELECT j.brand_id,j.connection_id,j.id,j.attempts,j.max_attempts,j.deadline_at,clock_timestamp()+GREATEST(`+crmRetryDelay+`,$9*INTERVAL '1 millisecond') AS retry_at
            FROM crm_jobs j WHERE `+crmJobScope+`
        ), transition AS (
            SELECT r.brand_id,r.connection_id,r.id,r.retry_at,CASE
                WHEN $8='renew' THEN 'running'
                WHEN $8='retry' AND $9<=300000 AND r.attempts<r.max_attempts AND r.retry_at<r.deadline_at THEN 'retrying'
                WHEN $8='succeeded' THEN 'succeeded' ELSE 'failed'
            END AS state FROM retry r
        )
        UPDATE crm_jobs j SET state=p.state,
            diagnostic=CASE WHEN $8='renew' THEN j.diagnostic ELSE $12 END,
            lease_owner=CASE WHEN p.state='running' THEN j.lease_owner END,
            lease_until=CASE WHEN p.state='running' THEN LEAST(j.deadline_at,clock_timestamp()+$10*INTERVAL '1 second') END,
            available_at=CASE WHEN p.state='retrying' THEN p.retry_at ELSE j.available_at END,
            finished_at=CASE WHEN p.state IN ('failed','succeeded') THEN clock_timestamp() END
        FROM transition p WHERE `+crmJobScope+` AND j.state='running'
            AND (j.brand_id,j.connection_id,j.id)=(p.brand_id,p.connection_id,p.id) AND j.fence=$4 AND j.lease_owner=$5 AND j.requested_by=$6 AND j.config_generation=$7
            AND j.credential_generation=$11 AND j.lease_until>clock_timestamp()
        RETURNING `+crmJobColumns, lease.BrandID, lease.ConnectionID, lease.ID, lease.Fence, *lease.LeaseOwner,
			lease.RequestedBy, lease.ConfigGeneration, action, crmDelayMillis(retryAfter), crmLeaseSeconds, lease.CredentialGeneration, diagnostic)
		if err != nil || write == nil {
			return err
		}
		if err = write(ctx, t.tx, job); err != nil {
			return err
		}
		var snapshotID int64
		return t.tx.GetContext(ctx, &snapshotID, `SELECT id FROM crm_snapshots
            WHERE brand_id=$1 AND connection_id=$2 AND job_id=$3 AND $4::timestamptz>clock_timestamp()`,
			job.BrandID, job.ConnectionID, job.ID, expires)
	})
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, usecase.ErrResourceHidden) || errors.Is(err, usecase.ErrForbidden) {
		err = ErrCRMLeaseLost
	}
	return
}
