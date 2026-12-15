package usecase

import (
	"context"
	"errors"
	"sync"
	"time"

	"srez/internal/entities"
)

var ErrDropBrandInactive = errors.New("drop brand is inactive")

type DropQuery struct {
	BrandID, FollowingUser int64
	Status, Slug           string
	Limit, Offset          int
}
type DropTeaser struct {
	Name     string `json:"name"`
	Image    string `json:"image_url,omitempty"`
	Position int    `json:"position"`
}
type PublicDrop struct {
	BrandName   string        `json:"brand_name" db:"brand_name"`
	BrandSlug   string        `json:"brand_slug" db:"brand_slug"`
	Logo        string        `json:"brand_logo_url,omitempty"`
	ServerTime  time.Time     `json:"server_time" db:"server_time"`
	Teasers     []DropTeaser  `json:"teasers,omitempty" db:"-"`
	Cards       []ProductCard `json:"-" db:"-"`
	ID          int64         `json:"id"`
	BrandID     int64         `json:"brand_id" db:"brand_id"`
	Title       string        `json:"title"`
	Description string        `json:"description"`
	Slug        string        `json:"slug"`
	ReleaseAt   time.Time     `json:"release_at" db:"release_at"`
	ReleasedAt  *time.Time    `json:"released_at,omitempty" db:"released_at"`
	Status      string        `json:"status"`
	Cover       string        `json:"cover_url,omitempty"`
	Names       []string      `json:"products" db:"-"`
}
type DueDrop struct {
	ID      int64
	BrandID int64 `db:"brand_id"`
}
type DropBacklog struct {
	Overdue         int64
	OldestSeconds   float64 `db:"oldest_seconds"`
	Released        int64
	MaxDelaySeconds float64 `db:"max_delay_seconds"`
}

type DropStore interface {
	DropBacklog(context.Context) (DropBacklog, error)
	PublicDrops(context.Context, DropQuery) ([]PublicDrop, error)
	ProcessDueDrop(context.Context, DropRelease) (int64, error)
}
type DropTx interface {
	DropCandidates(context.Context, int64, DropSelection) ([]DropCandidate, error)
	SetDropCover(context.Context, int64, int64, int64) error
	DropTime(context.Context) (time.Time, error)
	LoadDrop(context.Context, int64) (entities.Drop, error)
	SaveDrop(context.Context, *entities.Drop, []string) error
	BrandDrops(context.Context, DropQuery) ([]entities.Drop, error)
}
type Drops struct {
	management *Management
	store      DropStore
}

func NewDrops(m *Management, s DropStore) *Drops { return &Drops{m, s} }
func (s *Drops) List(ctx context.Context, uid int64, q DropQuery, workspace bool) ([]entities.Drop, []PublicDrop, error) {
	if q.Limit < 1 || q.Limit > 50 || q.Offset < 0 || q.Offset > 100000 || q.BrandID < 0 {
		return nil, nil, entities.ErrInvalidValue
	}
	switch q.Status {
	case "", "scheduled", "released":
	case "archived":
		if !workspace && q.BrandID == 0 {
			return nil, nil, entities.ErrInvalidValue
		}
	case "draft", "cancelled":
		if !workspace {
			return nil, nil, entities.ErrInvalidValue
		}
	default:
		return nil, nil, entities.ErrInvalidValue
	}
	if !workspace {
		items, e := s.store.PublicDrops(ctx, q)
		if e == nil && q.Slug != "" && len(items) == 0 {
			e = ErrResourceHidden
		}
		return nil, items, e
	}
	var items []entities.Drop
	e := s.management.brand(ctx, uid, q.BrandID, productsManage, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		var err error
		items, err = tx.BrandDrops(ctx, q)
		return err
	})
	return items, nil, e
}

type DropCommand struct {
	Action  string
	Version int64
	Fields  entities.DropFields
}

func (s *Drops) Change(ctx context.Context, uid, brand, id int64, c DropCommand) (entities.Drop, error) {
	var d entities.Drop
	if c.Action == "edit" || c.Action == "create" || c.Action == "reschedule" {
		date := dropInstant(c.Fields.ReleaseAt)
		if date.Year() < 1 || date.Year() > 9999 || date.IsZero() {
			return d, entities.ErrInvalidValue
		}
		c.Fields.ReleaseAt = date
	}
	e := s.management.brand(ctx, uid, brand, productsManage, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		if id != 0 {
			var err error
			d, err = tx.LoadDrop(ctx, id)
			if err != nil {
				return err
			}
			if d.Version != c.Version {
				return ErrConflict
			}
		} else if c.Action != "create" {
			return entities.ErrInvalidValue
		}
		now, clockErr := tx.DropTime(ctx)
		if clockErr != nil {
			return clockErr
		}
		switch c.Action {
		case "create", "edit":
			if id != 0 && (c.Action == "create" || d.Status != "draft") {
				return ErrConflict
			}
			if !c.Fields.Valid() {
				return entities.ErrInvalidValue
			}
			d.DropFields = c.Fields
			d.Status = "draft"
			d.BrandID = brand
		case "delete_cover":
			if d.Status != "draft" && d.Status != "scheduled" || d.CoverMediaID == nil {
				return ErrConflict
			}
			if e := tx.SetDropCover(ctx, id, d.Version, 0); e != nil {
				return e
			}
			d.CoverMediaID = nil
			d.Version++
			return nil
		case "schedule", "reschedule", "cancel", "archive":
			if c.Action == "reschedule" {
				d.ReleaseAt = c.Fields.ReleaseAt
			}
			if err := d.Transition(c.Action, now); err != nil {
				return err
			}
		default:
			return entities.ErrInvalidValue
		}

		var names []string
		if d.Status == "draft" || d.Status == "scheduled" {
			if d.Status == "scheduled" && b.Status() != entities.BrandActive {
				return ErrConflict
			}
			if c.Action != "reschedule" && d.UseBanner && b.BannerMediaID() == 0 {
				return entities.ErrNotReady
			}
			_, n, err := prepareDrop(ctx, tx, d, now, c.Action == "schedule")
			if err != nil {
				return err
			}
			if c.Action != "reschedule" {
				names = n
			}
		}
		return tx.SaveDrop(ctx, &d, names)
	})
	return d, e
}

// Validate every product before writing any publication.
func prepareDrop(ctx context.Context, tx ManagementTx, d entities.Drop, now time.Time, requireReady bool) ([]*entities.Product, []string, error) {
	products := make([]*entities.Product, 0, len(d.ProductIDs))
	names := make([]string, 0, len(d.ProductIDs))
	for _, id := range d.ProductIDs {
		p, e := tx.Product(ctx, id)
		if e != nil {
			return nil, nil, e
		}
		if p == nil || p.BrandID() != d.BrandID {
			return nil, nil, ErrResourceHidden
		}
		if p.Status() != entities.ProductDraft {
			return nil, nil, ErrConflict
		}
		names = append(names, p.Name())
		if !requireReady {
			continue
		}
		data, e := tx.Publication(ctx, id)
		if e != nil {
			return nil, nil, e
		}
		if e = p.Publish(data, nondecreasingTime(now, p.UpdatedAt())); e != nil {
			return nil, nil, e
		}
		products = append(products, p)
	}
	return products, names, nil
}
func (s *Drops) Release(ctx context.Context, key DueDrop) error {
	return s.management.repo.WithinBrand(ctx, key.BrandID, func(tx ManagementTx, b *entities.Brand) error {
		return releaseDrop(ctx, key, tx, b.Status())
	})
}

type DropRelease func(context.Context, DueDrop, ManagementTx, entities.BrandStatus) error

func releaseDrop(ctx context.Context, key DueDrop, tx ManagementTx, status entities.BrandStatus) error {
	d, e := tx.LoadDrop(ctx, key.ID)
	if e != nil {
		return e
	}
	now, clockErr := tx.DropTime(ctx)
	if clockErr != nil {
		return clockErr
	}
	if d.Status != "scheduled" || now.Before(d.ReleaseAt) {
		return nil
	}
	if status != entities.BrandActive {
		return ErrDropBrandInactive
	}
	if len(d.ProductIDs) == 0 {
		return entities.ErrNotReady
	}
	products, _, e := prepareDrop(ctx, tx, d, now, true)
	if e != nil {
		return e
	}
	now, e = tx.DropTime(ctx)
	if e != nil {
		return e
	}
	if e = d.Transition("release", now); e != nil {
		return e
	}
	if e = tx.SaveDrop(ctx, &d, nil); e != nil {
		return e
	}
	for _, p := range products {
		if e = tx.SaveProduct(ctx, *p); e != nil {
			return e
		}
	}
	return nil
}

func DropErrorCode(err error) string {
	switch {
	case errors.Is(err, ErrDropBrandInactive):
		return "inactive_brand"
	case errors.Is(err, entities.ErrNotReady), errors.Is(err, entities.ErrInvalidValue), errors.Is(err, ErrConflict), errors.Is(err, ErrResourceHidden):
		return "invalid_product"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	default:
		return "storage"
	}
}

// One transaction per slot. Never fetch more work than we can run.
func (s *Drops) Run(ctx context.Context, failed func(int64, error), observe ...func(DropBacklog, error)) {
	var workers sync.WaitGroup
	for slot := range 3 {
		workers.Go(func() {
			var nextSample time.Time
			for ctx.Err() == nil {
				// Sample on one existing slot without reserving another connection.
				if slot == 0 && len(observe) > 0 && !time.Now().Before(nextSample) {
					sample, end := context.WithTimeout(ctx, 2*time.Second)
					stats, e := s.store.DropBacklog(sample)
					end()
					if ctx.Err() != nil {
						return
					}
					for _, report := range observe {
						report(stats, e)
					}
					nextSample = time.Now().Add(time.Minute)
				}
				id, err := s.store.ProcessDueDrop(ctx, releaseDrop)
				if err != nil && !(ctx.Err() != nil && id == 0) {
					failed(id, err)
				}
				if id != 0 {
					continue
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(2 * time.Second):
				}
			}
		})
	}
	workers.Wait()
}

// Round up to PostgreSQL precision so fractional timestamps never release early.
func dropInstant(t time.Time) time.Time {
	return t.UTC().Add(time.Microsecond - time.Nanosecond).Truncate(time.Microsecond)
}
