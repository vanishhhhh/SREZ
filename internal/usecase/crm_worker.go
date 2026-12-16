package usecase

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"time"

	"srez/internal/integration"
)

const crmDBTimeout = 3 * time.Second

// RunWorker runs one sync at a time in this process. PostgreSQL coordinates
// claims between replicas and provider quotas between connections.
func (s *CRM) RunWorker(ctx context.Context, report func()) {
	if !s.WorkerEnabled() {
		return
	}
	worker := rand.Text()
	brands := make([]int64, 0, len(s.brands))
	for id := range s.brands {
		brands = append(brands, id)
	}
	for ctx.Err() == nil {
		dbCtx, cancel := context.WithTimeout(ctx, crmDBTimeout)
		_, err := s.jobs.RecoverForBrands(dbCtx, brands)
		var job CRMJob
		var found bool
		if err == nil {
			job, found, err = s.jobs.ClaimForBrands(dbCtx, worker, brands)
		}
		cancel()
		if err == nil && found {
			err = s.runSync(ctx, job)
			if err == nil || errors.Is(err, ErrCRMLeaseLost) {
				continue
			}
		}
		if err != nil && ctx.Err() == nil && report != nil {
			report()
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-ctx.Done():
		case <-timer.C:
		}
		timer.Stop()
	}
}

func (s *CRM) runSync(ctx context.Context, job CRMJob) error {
	dbCtx, cancelDB := context.WithTimeout(ctx, crmDBTimeout)
	connection, credentials, err := s.syncCredential(dbCtx, job)
	cancelDB()
	if err != nil {
		return s.finishSyncError(ctx, job, err)
	}
	adapter, ok := s.registry.Catalog(connection.Provider)
	if !ok {
		return s.finishSyncError(ctx, job, &integration.Error{Code: integration.InvalidConfig})
	}

	readCtx, cancel := context.WithCancelCause(ctx)
	heartbeatDone := make(chan struct{})
	go s.syncHeartbeat(readCtx, cancel, job, heartbeatDone)
	gated := integration.WithRequestGate(readCtx, func(requestCtx context.Context, _ integration.AccountID) (func(time.Duration), error) {
		release, err := s.jobs.AcquireProviderSlot(requestCtx, connection.Provider, connection.Account, rand.Text())
		if err != nil {
			return nil, err
		}
		guardCtx, stop := context.WithTimeout(requestCtx, crmDBTimeout)
		err = s.jobs.Guard(guardCtx, job)
		stop()
		if err != nil {
			release(0)
			return nil, err
		}
		return release, nil
	})
	settings := connection.Settings
	snapshot, err := adapter.ReadCatalog(gated, integration.ConnectionConfig{
		ExpectedAccount: connection.Account, Stores: settings.Stores, PriceType: settings.PriceType,
		CurrencyID: settings.CurrencyID,
	}, credentials)
	heartbeatErr := context.Cause(readCtx)
	cancel(nil)
	<-heartbeatDone
	if heartbeatErr != nil {
		return heartbeatErr
	}
	if err != nil {
		return s.finishSyncError(ctx, job, err)
	}
	if snapshot.Identity.Provider != connection.Provider || snapshot.Identity.Account != connection.Account ||
		!slices.Equal(snapshot.Identity.Stores, settings.Stores) ||
		snapshot.PriceType != settings.PriceType || snapshot.CurrencyID != settings.CurrencyID {
		return s.finishSyncError(ctx, job, ErrCRMInvalidSnapshot)
	}
	dbCtx, cancelDB = context.WithTimeout(ctx, crmDBTimeout)
	_, err = s.jobs.Renew(dbCtx, job)
	cancelDB()
	if err != nil {
		return err
	}
	writeCtx, cancelWrite := context.WithTimeout(ctx, 22*time.Second)
	err = s.jobs.SaveSnapshot(writeCtx, job, snapshot)
	cancelWrite()
	if err == nil || errors.Is(err, ErrCRMLeaseLost) || ctx.Err() != nil {
		return err
	}
	return s.finishSyncError(ctx, job, err)
}

func (s *CRM) syncCredential(ctx context.Context, job CRMJob) (c CRMConnection, secret integration.Credentials, err error) {
	var envelope integration.CredentialEnvelope
	err = s.within(ctx, job.BrandID, job.RequestedBy, func(tx CRMTx) error {
		c, err = tx.Connection(ctx, job.ConnectionID)
		if err != nil {
			return err
		}
		if c.State != CRMActive || c.ConfigGeneration != job.ConfigGeneration ||
			c.CredentialGeneration != job.CredentialGeneration {
			return ErrCRMLeaseLost
		}
		envelope, err = tx.Credential(ctx, c)
		return err
	})
	if errors.Is(err, ErrForbidden) || errors.Is(err, ErrResourceHidden) {
		err = ErrCRMLeaseLost
	}
	if err != nil {
		return
	}
	if err = s.jobs.Guard(ctx, job); err != nil {
		return
	}
	secret, err = s.keys.Open(c.credentialScope(), envelope)
	return
}

func (s *CRM) syncHeartbeat(ctx context.Context, cancel context.CancelCauseFunc, job CRMJob, done chan<- struct{}) {
	defer close(done)
	ticker := time.NewTicker(6 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			dbCtx, stop := context.WithTimeout(ctx, crmDBTimeout)
			_, err := s.jobs.Renew(dbCtx, job)
			stop()
			if err != nil {
				cancel(err)
				return
			}
		}
	}
}

func (s *CRM) finishSyncError(ctx context.Context, job CRMJob, failure error) error {
	if ctx.Err() != nil || errors.Is(failure, ErrCRMLeaseLost) {
		return failure
	}
	diagnostic, retry := "storage_unavailable", true
	var delay time.Duration
	var provider *integration.Error
	switch {
	case errors.Is(failure, ErrCRMInvalidSnapshot):
		diagnostic, retry = "invalid_response", false
	case errors.Is(failure, integration.ErrCredentialUnavailable):
		diagnostic, retry = "credential_unavailable", false
	case errors.As(failure, &provider):
		diagnostic = crmDiagnostic(failure)
		if provider.Code == integration.PaginationInconsistency {
			diagnostic = string(provider.Code)
		}
		retry = provider.Code == integration.RateLimited || provider.Code == integration.ProviderUnavailable ||
			provider.Code == integration.RequestTimeout || provider.Code == integration.PaginationInconsistency
		delay = provider.RetryAfter
	}
	dbCtx, cancel := context.WithTimeout(ctx, crmDBTimeout)
	defer cancel()
	_, err := s.jobs.FinishAttempt(dbCtx, job, diagnostic, retry, delay)
	return err
}
