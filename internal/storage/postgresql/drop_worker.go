package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/usecase"
)

type dropClaim struct {
	key       usecase.DueDrop
	version   int64
	releaseAt time.Time
	attempts  int
}

// Hold both locks through publication or retry bookkeeping. Losing the
// connection rolls back the transaction and makes the job claimable again.
func (m *Management) ProcessDueDrop(stop context.Context, release usecase.DropRelease) (int64, error) {
	return m.processDueDrop(stop, release, 12*time.Second)
}

func (m *Management) processDueDrop(stop context.Context, release usecase.DropRelease, budget time.Duration) (int64, error) {
	if stop.Err() != nil {
		return 0, nil
	}
	claim, finishClaim := context.WithTimeout(stop, 4*time.Second)
	defer finishClaim()
	conn, err := m.db.Connx(claim)
	if err != nil {
		return 0, err
	}
	defer conn.Close()
	// Reserve time for the claim and for rollback/retry after the publication deadline.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(stop), budget+10*time.Second)
	defer cancel()
	tx, err := conn.BeginTxx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var job dropClaim
	var status entities.BrandStatus
	err = tx.QueryRowxContext(claim, `SELECT d.id,d.brand_id,b.status,d.version,d.release_at,d.attempt_count FROM drops d JOIN brands b ON b.id=d.brand_id
 WHERE d.status='scheduled' AND COALESCE(d.next_attempt_at,d.release_at)<=statement_timestamp()
 AND d.release_at<=statement_timestamp()
 ORDER BY COALESCE(d.next_attempt_at,d.release_at),d.id LIMIT 1 FOR UPDATE OF b,d SKIP LOCKED`).Scan(&job.key.ID, &job.key.BrandID, &status, &job.version, &job.releaseAt, &job.attempts)
	if stop.Err() != nil || errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if _, err = tx.ExecContext(ctx, "SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='2s'; SAVEPOINT publication"); err != nil {
		return 0, err
	}
	work, finish := context.WithTimeout(ctx, budget)
	defer finish()
	failure := release(work, job.key, &managementTx{tx, job.key.BrandID}, status)
	if failure == nil {
		// Force deferred media checks while the publication savepoint can still roll back.
		_, failure = tx.ExecContext(work, "SET CONSTRAINTS ALL IMMEDIATE")
	}
	if work.Err() != nil {
		failure = work.Err()
	}
	if failure != nil {
		var pg *pq.Error
		if errors.As(failure, &pg) && (pg.Code == "55P03" || pg.Code == "57014") {
			failure = context.DeadlineExceeded
		}
		if _, err = tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT publication"); err != nil {
			if !errors.Is(failure, context.DeadlineExceeded) {
				return 0, err
			}
			// lib/pq can discard the connection when a deadline interrupts SQL.
			// Release the slot before borrowing another. A new owner may already
			// have completed, moved, cancelled or retried this exact job.
			tx.Rollback()
			conn.Close()
			retry, done := context.WithTimeout(context.WithoutCancel(stop), 3*time.Second)
			defer done()
			saved, e := job.retry(retry, m.db, failure)
			if e != nil || !saved {
				return 0, e
			}
			return job.key.ID, failure
		}
		saved, e := job.retry(ctx, tx, failure)
		if e != nil || !saved {
			return 0, e
		}
	}
	if err = tx.Commit(); err != nil {
		return 0, err
	}
	return job.key.ID, failure
}

type retryExecutor interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func (job dropClaim) retry(ctx context.Context, db retryExecutor, failure error) (bool, error) {
	r, e := db.ExecContext(ctx, `UPDATE drops SET last_error=$2,attempt_count=attempt_count+1,
 next_attempt_at=clock_timestamp()+make_interval(secs=>least(600,10*(1<<least(attempt_count,6))))
 WHERE id=$1 AND status='scheduled' AND version=$3 AND release_at=$4 AND attempt_count=$5 AND brand_id=$6`,
		job.key.ID, usecase.DropErrorCode(failure), job.version, job.releaseAt, job.attempts, job.key.BrandID)
	if e != nil {
		return false, e
	}
	n, e := r.RowsAffected()
	return n == 1, e
}

// Include scheduled drops in backoff: their original deadlines still matter.
func (m *Management) DropBacklog(ctx context.Context) (usecase.DropBacklog, error) {
	var b usecase.DropBacklog
	e := m.db.GetContext(ctx, &b, `SELECT
 count(*) FILTER(WHERE status='scheduled') AS overdue,
 COALESCE(extract(epoch FROM statement_timestamp()-min(release_at) FILTER(WHERE status='scheduled')),0) AS oldest_seconds,
 count(released_at) AS released,
 COALESCE(max(extract(epoch FROM released_at-release_at)),0) AS max_delay_seconds
 FROM drops WHERE (status='scheduled' AND release_at<=statement_timestamp())
 OR released_at>=statement_timestamp()-interval '1 minute'`)
	return b, e
}
