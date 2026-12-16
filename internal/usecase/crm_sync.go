package usecase

import (
	"context"
	"crypto/sha256"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"srez/internal/entities"
	"srez/internal/integration"
)

var (
	ErrCRMLeaseLost       = errors.New("CRM job lease lost")
	ErrCRMWorkerDisabled  = errors.New("CRM worker is disabled")
	ErrCRMInvalidSnapshot = errors.New("invalid CRM snapshot")
)

const CRMListSize = 30

type CRMJob struct {
	BrandID              int64      `db:"brand_id" json:"-"`
	ConnectionID         int64      `db:"connection_id" json:"-"`
	ID                   int64      `json:"id"`
	RequestedBy          int64      `db:"requested_by" json:"-"`
	State                string     `json:"state"`
	ConfigGeneration     int64      `db:"config_generation" json:"-"`
	CredentialGeneration int64      `db:"credential_generation" json:"-"`
	Attempts             int        `json:"attempts"`
	MaxAttempts          int        `db:"max_attempts" json:"max_attempts"`
	Fence                int64      `json:"-"`
	CreatedAt            time.Time  `db:"created_at" json:"created_at"`
	AvailableAt          time.Time  `db:"available_at" json:"available_at"`
	DeadlineAt           time.Time  `db:"deadline_at" json:"-"`
	LeaseOwner           *string    `db:"lease_owner" json:"-"`
	LeaseUntil           *time.Time `db:"lease_until" json:"-"`
	FinishedAt           *time.Time `db:"finished_at" json:"finished_at"`
	Diagnostic           string     `json:"diagnostic,omitempty"`
}

type CRMSnapshot struct {
	ID           int64     `json:"id"`
	JobID        int64     `db:"job_id" json:"job_id"`
	StartedAt    time.Time `db:"started_at" json:"started_at"`
	FinishedAt   time.Time `db:"finished_at" json:"finished_at"`
	ProductCount int       `db:"product_count" json:"product_count"`
	OfferCount   int       `db:"offer_count" json:"offer_count"`
}

type CRMSnapshotItem struct {
	ID          string    `db:"external_id" json:"id"`
	ProductID   string    `db:"parent_external_id" json:"product_id"`
	Kind        string    `json:"kind"`
	ProductName string    `db:"product_name" json:"product_name"`
	Name        string    `json:"name"`
	SKU         string    `json:"sku"`
	Size        string    `json:"size"`
	Color       string    `json:"color"`
	Archived    bool      `json:"archived"`
	PriceMinor  *string   `db:"price_minor" json:"price_minor"`
	PriceState  string    `db:"price_state" json:"price_state"`
	ObservedAt  time.Time `db:"observed_at" json:"observed_at"`
}

type CRMItemStock struct {
	OfferID      string                   `db:"external_id" json:"offer_id"`
	Kind         string                   `db:"offer_kind" json:"kind"`
	StoreID      string                   `db:"store_id" json:"store_id"`
	StoreName    *string                  `db:"store_name" json:"store_name,omitempty"`
	Quantity     *string                  `json:"quantity"`
	QuantityKind integration.QuantityKind `db:"quantity_kind" json:"quantity_kind"`
	State        string                   `db:"stock_state" json:"state"`
}

type CRMAssortment struct {
	Items    []CRMSnapshotItem    `json:"items"`
	Stock    []CRMItemStock       `json:"stock"`
	NextPage bool                 `json:"next_page"`
	Currency integration.Currency `json:"currency"`
}

type CRMSnapshotFilter struct {
	Query   string
	Archive string
	Offset  int
}

type CRMJobStore interface {
	EnqueueManual(context.Context, int64, int64, int64, string, [32]byte) (CRMJob, error)
	Get(context.Context, int64, int64, int64, int64) (CRMJob, error)
	ListJobs(context.Context, int64, int64, int64, int64) ([]CRMJob, error)
	Cancel(context.Context, int64, int64, int64, int64) (CRMJob, error)
	Snapshots(context.Context, int64, int64, int64, int64, int) ([]CRMSnapshot, error)
	Assortment(context.Context, int64, int64, int64, int64, CRMSnapshotFilter) (CRMAssortment, error)
	ClaimForBrands(context.Context, string, []int64) (CRMJob, bool, error)
	RecoverForBrands(context.Context, []int64) (int64, error)
	Guard(context.Context, CRMJob) error
	Renew(context.Context, CRMJob) (CRMJob, error)
	FinishAttempt(context.Context, CRMJob, string, bool, time.Duration) (CRMJob, error)
	SaveSnapshot(context.Context, CRMJob, integration.Snapshot) error
	AcquireProviderSlot(context.Context, integration.ProviderID, integration.AccountID, string) (func(time.Duration), error)
	TakeDiscoverySlot(context.Context, int64, int64, integration.ProviderID) (time.Time, error)
	CheckDiscoverySlot(context.Context, int64, int64, integration.ProviderID, time.Time) error
}

func (s *CRM) ConfigureSync(store CRMJobStore, worker bool) {
	s.jobs = store
	s.workerEnabled = worker && store != nil
}

func (s *CRM) WorkerEnabled() bool {
	return s != nil && s.workerEnabled
}

func (s *CRM) syncAccess(brand int64) error {
	if _, ok := s.brands[brand]; !ok || s.jobs == nil {
		return ErrResourceHidden
	}
	return nil
}

func (s *CRM) catalogAccess(ctx context.Context, actor, brand, connection int64) error {
	if err := s.syncAccess(brand); err != nil {
		return err
	}
	c, err := s.Get(ctx, actor, brand, connection)
	if err != nil {
		return err
	}
	if !c.Capabilities.Catalog {
		return ErrResourceHidden
	}
	return nil
}

func (s *CRM) StartSync(ctx context.Context, actor, brand, connection int64, key string) (CRMJob, error) {
	if err := s.catalogAccess(ctx, actor, brand, connection); err != nil {
		return CRMJob{}, err
	}
	if !s.WorkerEnabled() {
		return CRMJob{}, ErrCRMWorkerDisabled
	}
	return s.jobs.EnqueueManual(ctx, actor, brand, connection, key, sha256.Sum256([]byte("preview:v1")))
}

func (s *CRM) Jobs(ctx context.Context, actor, brand, connection, before int64) ([]CRMJob, error) {
	if err := s.catalogAccess(ctx, actor, brand, connection); err != nil {
		return nil, err
	}
	return s.jobs.ListJobs(ctx, actor, brand, connection, before)
}

func (s *CRM) Job(ctx context.Context, actor, brand, connection, job int64, cancel bool) (CRMJob, error) {
	if err := s.catalogAccess(ctx, actor, brand, connection); err != nil {
		return CRMJob{}, err
	}
	if cancel {
		return s.jobs.Cancel(ctx, actor, brand, connection, job)
	}
	return s.jobs.Get(ctx, actor, brand, connection, job)
}

func (s *CRM) Snapshots(ctx context.Context, actor, brand, connection, before int64, limit int) ([]CRMSnapshot, error) {
	if err := s.catalogAccess(ctx, actor, brand, connection); err != nil {
		return nil, err
	}
	return s.jobs.Snapshots(ctx, actor, brand, connection, before, limit)
}

func (s *CRM) Assortment(ctx context.Context, actor, brand, connection, snapshot int64, filter CRMSnapshotFilter) (CRMAssortment, error) {
	if err := s.catalogAccess(ctx, actor, brand, connection); err != nil {
		return CRMAssortment{}, err
	}
	filter.Query = strings.TrimSpace(filter.Query)
	if !utf8.ValidString(filter.Query) || len(filter.Query) > 256 || strings.ContainsRune(filter.Query, 0) ||
		filter.Offset < 0 || filter.Offset > 50000 ||
		(filter.Archive != "" && filter.Archive != "active" && filter.Archive != "archived") {
		return CRMAssortment{}, entities.ErrInvalidValue
	}
	return s.jobs.Assortment(ctx, actor, brand, connection, snapshot, filter)
}
