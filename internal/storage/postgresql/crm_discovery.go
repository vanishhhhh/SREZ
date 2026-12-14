package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"srez/internal/usecase"
)

func (q *CRMQueue) TakeDiscoverySlot(ctx context.Context, actor, brand int64) (expires time.Time, err error) {
	err = q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		err := t.tx.GetContext(ctx, &expires, `INSERT INTO crm_discovery_limits (brand_id,available_at)
            VALUES ($1,clock_timestamp()+INTERVAL '20 seconds')
            ON CONFLICT (brand_id) DO UPDATE SET available_at=clock_timestamp()+INTERVAL '20 seconds'
            WHERE crm_discovery_limits.available_at<=clock_timestamp()
            RETURNING available_at`, brand)
		if errors.Is(err, sql.ErrNoRows) {
			return usecase.ErrCRMRateLimited
		}
		return err
	})
	return
}

func (q *CRMQueue) CheckDiscoverySlot(ctx context.Context, actor, brand int64, expires time.Time) error {
	return q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		var allowed bool
		err := store.(*crmTx).tx.GetContext(ctx, &allowed, `SELECT EXISTS (SELECT 1 FROM crm_discovery_limits
            WHERE brand_id=$1 AND available_at=$2 AND available_at>clock_timestamp())`, brand, expires)
		if err != nil {
			return err
		}
		if !allowed {
			return usecase.ErrCRMRateLimited
		}
		return nil
	})
}
