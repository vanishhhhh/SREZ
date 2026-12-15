package postgresql_test

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"io"
	"testing"
	"time"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func scheduledFixture(t *testing.T) (pvmFixture, *usecase.Drops, entities.Drop) {
	t.Helper()
	f, s, d := dropFixture(t)
	d, e := s.Change(t.Context(), f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	pvmCheck(t, e)
	exec(t, f.db, "UPDATE drops SET release_at=now()-interval '1 minute' WHERE id=$1", d.ID)
	return f, s, d
}

func TestDropPublicationBudget(t *testing.T) {
	f, s, d := scheduledFixture(t)
	ctx := t.Context()
	repo := postgresql.NewManagement(f.db)
	id, e := postgresql.ProcessDueDropWithBudget(repo, ctx, func(work context.Context, key usecase.DueDrop, tx usecase.ManagementTx, _ entities.BrandStatus) error {
		// Write inside the savepoint, then hold the callback until its budget expires.
		item, err := tx.LoadDrop(work, key.ID)
		if err != nil {
			return err
		}
		item.Status = "cancelled"
		if err = tx.SaveDrop(work, &item, nil); err != nil {
			return err
		}
		<-work.Done()
		return nil
	}, 200*time.Millisecond)
	if id != d.ID || !errors.Is(e, context.DeadlineExceeded) {
		t.Fatal(id, e)
	}
	after, e := s.Detail(ctx, f.owner, f.brand, d.ID)
	pvmCheck(t, e)
	if after.Version != d.Version || after.Status != "scheduled" || after.Attempts != 1 || after.NextAttemptAt == nil || after.LastError == nil || *after.LastError != "timeout" {
		t.Fatal(after)
	}
	keys, e := repo.DueDrops(ctx, 0)
	pvmCheck(t, e)
	if len(keys) != 0 {
		t.Fatal("retried without backoff")
	}
	stats, e := repo.DropBacklog(ctx)
	pvmCheck(t, e)
	if stats.Overdue != 1 || stats.OldestSeconds < 60 || stats.Released != 0 {
		t.Fatal(stats)
	}
	exec(t, f.db, "UPDATE drops SET next_attempt_at=now()")
	pvmCheck(t, s.Release(ctx, usecase.DueDrop{ID: d.ID, BrandID: f.brand}))
	stats, e = repo.DropBacklog(ctx)
	pvmCheck(t, e)
	if stats.Overdue != 0 || stats.Released != 1 || stats.MaxDelaySeconds < 60 {
		t.Fatal(stats)
	}
}

func TestDropRescheduleIncomplete(t *testing.T) {
	f, s, d := scheduledFixture(t)
	ctx := t.Context()
	repo := postgresql.NewManagement(f.db)
	exec(t, f.db, "UPDATE products SET name='Unannounced',price_kopecks=0 WHERE id=$1", f.product)
	key := usecase.DueDrop{ID: d.ID, BrandID: f.brand}
	if !errors.Is(s.Release(ctx, key), entities.ErrNotReady) {
		t.Fatal("released incomplete drop")
	}
	exec(t, f.db, "UPDATE drops SET attempt_count=1,last_error='invalid_product',next_attempt_at=now()")
	cmd := usecase.DropCommand{Action: "reschedule", Version: d.Version, Fields: entities.DropFields{ReleaseAt: d.ReleaseAt.Add(time.Hour)}}
	after, e := s.Change(ctx, f.owner, f.brand, d.ID, cmd)
	pvmCheck(t, e)
	if after.Attempts != 0 || after.LastError != nil || after.NextAttemptAt != nil || after.Version != d.Version+1 || !after.ReleaseAt.Equal(cmd.Fields.ReleaseAt) {
		t.Fatal(after)
	}
	if _, e = s.Change(ctx, f.owner, f.brand, d.ID, cmd); !errors.Is(e, usecase.ErrConflict) {
		t.Fatal(e)
	}
	rows, e := repo.PublicDrops(ctx, usecase.DropQuery{Slug: d.Slug, Limit: 1})
	pvmCheck(t, e)
	if len(rows) != 1 || len(rows[0].Teasers) != 1 || rows[0].Teasers[0].Name != "PVM Product" {
		t.Fatal(rows)
	}
	var reserved bool
	pvmCheck(t, f.db.Get(&reserved, "SELECT reserved_id=$1 FROM drop_products WHERE drop_id=$2", f.product, d.ID))
	if !reserved {
		t.Fatal("lost reservation")
	}
	exec(t, f.db, "UPDATE drops SET release_at=now()")
	if !errors.Is(s.Release(ctx, key), entities.ErrNotReady) {
		t.Fatal("skipped validation after reschedule")
	}
}

type variantObjects struct{ dropObjects }

func (o variantObjects) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	if _, ok := o.dropObjects[key]; !ok {
		return nil, usecase.ErrMediaObjectMissing
	}
	return o.dropObjects.Get(ctx, key)
}
func TestDropCoverVariantsGC(t *testing.T) {
	f, s, d := scheduledFixture(t)
	ctx := t.Context()
	objects := variantObjects{dropObjects{}}
	media := usecase.NewMedia(postgresql.NewMedia(f.db), objects, "srez-media", f.m)
	var buf bytes.Buffer
	pvmCheck(t, png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 1600, 200))))
	req := usecase.MediaRequest{Purpose: usecase.DropCoverPurpose, BrandID: f.brand, DropID: d.ID, Version: d.Version, ContentType: "image/png", SizeBytes: int64(buf.Len())}
	u, e := media.Create(ctx, f.owner, req)
	pvmCheck(t, e)
	u, e = media.Upload(ctx, f.owner, u.ID, req.ContentType, req.SizeBytes, bytes.NewReader(buf.Bytes()))
	pvmCheck(t, e)
	for _, width := range []int{480, 960, 1440} {
		var got int
		e = media.DeliverSize(ctx, 0, u.AssetID, width, func(_ *usecase.MediaAsset, data []byte) {
			cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
			pvmCheck(t, err)
			got = cfg.Width
		})
		pvmCheck(t, e)
		if got != width {
			t.Fatal(width, got)
		}
	}
	if len(objects.dropObjects) != 4 {
		t.Fatal("missing variant")
	}
	_, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "delete_cover", Version: d.Version + 1})
	pvmCheck(t, e)
	exec(t, f.db, "UPDATE media_assets SET delete_after=now()-interval '1 second' WHERE id=$1", u.AssetID)
	pvmCheck(t, media.Cleanup(ctx))
	if len(objects.dropObjects) != 0 {
		t.Fatal("orphaned variants")
	}
}

// An interrupted lib/pq query can invalidate the entire connection. Queue a
// competing write before interrupting the query so it wins the released lock.
func TestDropSQLDeadline(t *testing.T) {
	for _, move := range []bool{false, true} {
		name := "retry"
		if move {
			name = "concurrent_reschedule"
		}
		t.Run(name, func(t *testing.T) {
			f, s, d := scheduledFixture(t)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			lock, e := f.db.BeginTxx(ctx, nil)
			pvmCheck(t, e)
			defer lock.Rollback()
			_, e = lock.ExecContext(ctx, "SELECT id FROM products WHERE id=$1 FOR UPDATE", f.product)
			pvmCheck(t, e)
			moved := make(chan error, 1)
			id, e := postgresql.ProcessDueDropWithBudget(postgresql.NewManagement(f.db), ctx, func(work context.Context, k usecase.DueDrop, tx usecase.ManagementTx, _ entities.BrandStatus) error {
				if move {
					go func() {
						_, e := f.db.ExecContext(ctx, "UPDATE drops SET version=version+1,release_at=now()+interval '1 hour' WHERE id=$1", d.ID)
						moved <- e
					}()
					for {
						var blocked bool
						err := f.db.GetContext(work, &blocked, "SELECT EXISTS(SELECT FROM pg_locks WHERE relation='drops'::regclass AND cardinality(pg_blocking_pids(pid))>0)")
						if err != nil {
							return err
						}
						if blocked {
							break
						}
					}
				}
				_, err := tx.Product(work, f.product)
				return err
			}, 500*time.Millisecond)
			pvmCheck(t, lock.Rollback())
			if move {
				pvmCheck(t, <-moved)
				if e != nil || id != 0 {
					t.Fatal(id, e)
				}
			} else if !errors.Is(e, context.DeadlineExceeded) || id != d.ID {
				t.Fatal(id, e)
			}
			after, e := s.Detail(ctx, f.owner, f.brand, d.ID)
			pvmCheck(t, e)
			if move {
				if after.Version != d.Version+1 || after.Attempts != 0 || after.LastError != nil || after.NextAttemptAt != nil {
					t.Fatal(after)
				}
			} else if after.Attempts != 1 || after.NextAttemptAt == nil || after.LastError == nil || *after.LastError != "timeout" {
				t.Fatal(after)
			}
		})
	}
}

func TestDropDetailAtCapacity(t *testing.T) {
	f, s, d := dropFixture(t)
	exec(t, f.db, `DO $$ DECLARE b bigint; p bigint; c bigint; d bigint; BEGIN
 SELECT id,brand_id INTO d,b FROM drops;
 FOR i IN 2..50 LOOP
 INSERT INTO products(brand_id,name,description,price_kopecks,category,materials,status,created_at,updated_at) VALUES(b,'Product','Description',10000,'hoodie',ARRAY['cotton'],'draft',now(),now()) RETURNING id INTO p;
 INSERT INTO product_colors(product_id,color,color_key) VALUES(p,'Black','black') RETURNING id INTO c;
 INSERT INTO product_color_images(product_color_id,url,position) VALUES(c,'https://example.com/front.jpg',0);
 INSERT INTO product_variants(product_color_id,size,size_key,stock,sku) VALUES(c,'M','m',0,'');
 INSERT INTO drop_products(drop_id,brand_id,status,product_id,position,preview_name) VALUES(d,b,'draft',p,i,'Product');
 END LOOP;END $$`)
	start := time.Now()
	detail, e := s.Detail(t.Context(), f.owner, f.brand, d.ID)
	t.Logf("full DropDetail request, 50 products: %s", time.Since(start))
	pvmCheck(t, e)
	if !detail.Ready || len(detail.Products) != 50 {
		t.Fatal("missing or unready members")
	}
}
