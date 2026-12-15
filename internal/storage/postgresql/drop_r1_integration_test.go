package postgresql_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"testing"
	"time"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func dropFixture(t *testing.T) (pvmFixture, *usecase.Drops, entities.Drop) {
	t.Helper()
	f := newPVMFixture(t, false)
	exec(t, f.db, "UPDATE brands SET status='active',description='Active brand',logo_url='https://example.com/logo.jpg' WHERE id=$1", f.brand)
	s := usecase.NewDrops(f.m, postgresql.NewManagement(f.db))
	d, e := s.Change(t.Context(), f.owner, f.brand, 0, usecase.DropCommand{Action: "create", Fields: entities.DropFields{Title: "Capsule", Slug: "capsule", ProductIDs: []int64{f.product}, ReleaseAt: time.Now().UTC().Add(time.Hour)}})
	pvmCheck(t, e)
	return f, s, d
}

// Hold the initial application check in the past. The final SQL write
// must reject a deadline that elapsed during preparation.
type earlierClockRepo struct{ *postgresql.Management }
type earlierClockTx struct{ usecase.ManagementTx }

func (t earlierClockTx) DropTime(context.Context) (time.Time, error) {
	return time.Unix(1, 0).UTC(), nil
}
func (r earlierClockRepo) WithinBrand(ctx context.Context, id int64, fn func(usecase.ManagementTx, *entities.Brand) error) error {
	return r.Management.WithinBrand(ctx, id, func(tx usecase.ManagementTx, b *entities.Brand) error { return fn(earlierClockTx{tx}, b) })
}

func TestDropFinalScheduleClock(t *testing.T) {
	f, s, d := dropFixture(t)
	ctx := t.Context()
	repo := postgresql.NewManagement(f.db)
	early := usecase.NewDrops(usecase.NewManagement(earlierClockRepo{repo}), repo)
	past := time.Unix(1000000000, 0).UTC()
	exec(t, f.db, "UPDATE drops SET release_at=$1 WHERE id=$2", past, d.ID)
	_, e := early.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	if !errors.Is(e, usecase.ErrConflict) {
		t.Fatal(e)
	}
	exec(t, f.db, "UPDATE drops SET release_at=$1 WHERE id=$2", d.ReleaseAt, d.ID)
	d, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	pvmCheck(t, e)
	_, e = early.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "reschedule", Version: d.Version, Fields: entities.DropFields{ReleaseAt: past}})
	if !errors.Is(e, usecase.ErrConflict) {
		t.Fatal(e)
	}
	after, e := s.Detail(ctx, f.owner, f.brand, d.ID)
	pvmCheck(t, e)
	if after.Version != d.Version || !after.ReleaseAt.Equal(d.ReleaseAt) || after.Status != "scheduled" {
		t.Fatal(after)
	}
}

type dropObjects map[string][]byte

func (o dropObjects) Ready(context.Context) error { return nil }
func (o dropObjects) Get(_ context.Context, key string) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(o[key])), nil
}
func (o dropObjects) Put(_ context.Context, key, mime string, r io.Reader) error {
	b, e := io.ReadAll(r)
	o[key] = b
	return e
}
func (o dropObjects) Delete(_ context.Context, key string) error { delete(o, key); return nil }

func TestDropMediaAndArchive(t *testing.T) {
	f, s, d := dropFixture(t)
	ctx := t.Context()
	repo := postgresql.NewManagement(f.db)
	mrepo := postgresql.NewMedia(f.db)
	m := usecase.NewMedia(mrepo, dropObjects{}, "srez-media", f.m)
	var buf bytes.Buffer
	pvmCheck(t, png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 20, 20))))
	upload := func(req usecase.MediaRequest) int64 {
		t.Helper()
		req.ContentType = "image/png"
		req.SizeBytes = int64(buf.Len())
		u, e := m.Create(ctx, f.owner, req)
		pvmCheck(t, e)
		u, e = m.Upload(ctx, f.owner, u.ID, req.ContentType, req.SizeBytes, bytes.NewReader(buf.Bytes()))
		pvmCheck(t, e)
		return u.AssetID
	}
	cover := usecase.MediaRequest{Purpose: "drop_cover", BrandID: f.brand, DropID: d.ID, Version: d.Version, ContentType: "image/png", SizeBytes: int64(buf.Len())}
	if _, e := m.Create(ctx, f.owner+1, cover); !errors.Is(e, usecase.ErrResourceHidden) {
		t.Fatal(e)
	}
	first := upload(cover)
	if _, e := m.Create(ctx, f.owner, cover); !errors.Is(e, usecase.ErrConflict) {
		t.Fatal(e)
	}
	cover.Version++
	second := upload(cover)
	if _, e := mrepo.ReadableAsset(ctx, 0, second); e == nil {
		t.Fatal("public draft cover")
	}
	if _, e := mrepo.ReadableAsset(ctx, f.owner, first); e == nil {
		t.Fatal("replaced cover")
	}
	other, e := s.Change(ctx, f.owner, f.brand, 0, usecase.DropCommand{Action: "create", Fields: entities.DropFields{Title: "Other", Slug: "other", ReleaseAt: d.ReleaseAt}})
	pvmCheck(t, e)
	if _, e = f.db.Exec("UPDATE drops SET cover_media_id=$1 WHERE id=$2", second, other.ID); e == nil {
		t.Fatal("cross-drop cover")
	}
	banner := upload(usecase.MediaRequest{Purpose: "brand_banner", BrandID: f.brand})
	d.UseBanner = true
	d, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "edit", Version: cover.Version + 1, Fields: d.DropFields})
	pvmCheck(t, e)
	productImage := usecase.MediaRequest{Purpose: "product_image", ProductID: f.product, ColorID: f.color, ImageID: &f.image}
	preview := upload(productImage)
	d, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	pvmCheck(t, e)
	private := upload(productImage)
	name := "Private change"
	_, e = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{Name: &name}, "patch")
	pvmCheck(t, e)
	if _, e = mrepo.ReadableAsset(ctx, 0, private); e == nil {
		t.Fatal("draft image visible")
	}
	_, e = mrepo.ReadableAsset(ctx, 0, preview)
	pvmCheck(t, e)
	_, e = mrepo.ReadableAsset(ctx, 0, second)
	pvmCheck(t, e)
	get := func() usecase.PublicDrop {
		rows, e := repo.PublicDrops(ctx, usecase.DropQuery{Slug: d.Slug, Limit: 1})
		pvmCheck(t, e)
		if len(rows) != 1 {
			t.Fatal(rows)
		}
		return rows[0]
	}
	url := func(id int64) string { return fmt.Sprintf("/media/assets/%d/content", id) }
	page := get()
	if page.Cover != url(second) || len(page.Teasers) != 1 || page.Teasers[0].Image != url(preview) || page.Teasers[0].Name != "PVM Product" || page.Teasers[0].Position != 1 {
		t.Fatal(page)
	}
	banner = upload(usecase.MediaRequest{Purpose: "brand_banner", BrandID: f.brand})
	if get().Cover != url(second) {
		t.Fatal("banner replaced cover")
	}
	d, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "delete_cover", Version: d.Version})
	pvmCheck(t, e)
	if get().Cover != url(banner) {
		t.Fatal("no fallback")
	}
	pvmCheck(t, m.DeleteTarget(ctx, f.owner, usecase.MediaTarget{BrandID: f.brand, Purpose: "brand_banner"}))
	d, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "reschedule", Version: d.Version, Fields: entities.DropFields{ReleaseAt: d.ReleaseAt.Add(time.Hour)}})
	pvmCheck(t, e)
	exec(t, f.db, "UPDATE drops SET release_at=now() WHERE id=$1", d.ID)
	pvmCheck(t, s.Release(ctx, usecase.DueDrop{ID: d.ID, BrandID: f.brand}))
	page = get()
	if len(page.Cards) != 1 || page.Cards[0].Product.ID() != f.product || page.Cards[0].PreviewImageURL != url(private) || page.Cards[0].Product.Name() != name || len(page.Teasers) != 0 {
		t.Fatal(page)
	}
	_, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "archive", Version: d.Version + 1})
	pvmCheck(t, e)
	if get().Status != "archived" {
		t.Fatal("missing archive")
	}
	_, e = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "hide")
	pvmCheck(t, e)
	if len(get().Cards) != 0 {
		t.Fatal("hidden card")
	}
	exec(t, f.db, "UPDATE media_assets SET delete_after=now()-interval '1 second' WHERE state='deleting'")
	garbage, e := mrepo.Garbage(ctx)
	pvmCheck(t, e)
	ids := map[int64]bool{}
	for _, a := range garbage {
		ids[a.ID] = true
	}
	if !ids[first] || !ids[second] || !ids[preview] || ids[private] {
		t.Fatal(ids)
	}
}

// Observe the real claim transaction and stop only after its commit.
type observedDrops struct {
	*postgresql.Management
	claimed  func(context.Context, usecase.DueDrop)
	finished func(int64)
}

func (s observedDrops) ProcessDueDrop(ctx context.Context, fn usecase.DropRelease) (int64, error) {
	id, e := s.Management.ProcessDueDrop(ctx, func(c context.Context, k usecase.DueDrop, tx usecase.ManagementTx, b entities.BrandStatus) error {
		if s.claimed != nil {
			s.claimed(c, k)
		}
		return fn(c, k, tx, b)
	})
	if id != 0 {
		s.finished(id)
	}
	return id, e
}
func TestDropWorkerBackoff(t *testing.T) {
	f, s, d := dropFixture(t)
	ctx := t.Context()
	d, e := s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	pvmCheck(t, e)
	exec(t, f.db, "UPDATE drops SET release_at=now()-interval '1 minute'")
	exec(t, f.db, "UPDATE products SET price_kopecks=0")
	repo := postgresql.NewManagement(f.db)
	for i, delay := range []int{10, 20, 40, 80, 160, 320, 600, 600} {
		work, stop := context.WithTimeout(ctx, 4*time.Second)
		store := observedDrops{Management: repo, finished: func(int64) { stop() }}
		usecase.NewDrops(f.m, store).Run(work, func(id int64, err error) {
			if !errors.Is(err, entities.ErrNotReady) {
				t.Error(id, err)
			}
		})
		stop()
		detail, e := s.Detail(ctx, f.owner, f.brand, d.ID)
		pvmCheck(t, e)
		if detail.Attempts != i+1 || detail.LastError == nil || *detail.LastError != "invalid_product" || detail.NextAttemptAt == nil || detail.Version != d.Version {
			t.Fatal(detail)
		}
		var ok bool
		pvmCheck(t, f.db.Get(&ok, "SELECT extract(epoch from next_attempt_at-clock_timestamp()) BETWEEN $1::int-4 AND $1::int FROM drops", delay))
		if !ok {
			t.Fatal(delay)
		}
		id, e := repo.ProcessDueDrop(ctx, nil)
		pvmCheck(t, e)
		if id != 0 {
			t.Fatal("retried early")
		}
		if i < 7 {
			exec(t, f.db, "UPDATE drops SET next_attempt_at=now()")
		}
	}
	exec(t, f.db, "UPDATE products SET price_kopecks=10000")
	d, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "reschedule", Version: d.Version, Fields: d.DropFields})
	pvmCheck(t, e)
	if d.Attempts != 0 || d.NextAttemptAt != nil || d.LastError != nil {
		t.Fatal(d)
	}
}

func TestDropWorkersIndependentBrandsAndShutdown(t *testing.T) {
	f, s, d := dropFixture(t)
	ctx, done := context.WithTimeout(t.Context(), 12*time.Second)
	defer done()
	d, e := s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	pvmCheck(t, e)
	exec(t, f.db, "UPDATE drops SET release_at=now()-interval '1 hour'")
	// Other brands have valid products, each with its own reservation.
	exec(t, f.db, `DO $$ DECLARE b bigint; p bigint; c bigint; d bigint; BEGIN FOR i IN 1..34 LOOP
 INSERT INTO brands(name,slug,status,description,logo_url,created_at,updated_at) VALUES('Brand '||i,'brand-'||i,'active','Description','https://example.com/logo.jpg',now(),now()) RETURNING id INTO b;
 INSERT INTO products(brand_id,name,description,price_kopecks,category,materials,status,created_at,updated_at) VALUES(b,'Product','Description',10000,'hoodie',ARRAY['cotton'],'draft',now(),now()) RETURNING id INTO p;
 INSERT INTO product_colors(product_id,color,color_key) VALUES(p,'Black','black') RETURNING id INTO c;
 INSERT INTO product_color_images(product_color_id,url,position) VALUES(c,'https://example.com/front.jpg',0);
 INSERT INTO product_variants(product_color_id,size,size_key,stock,sku) VALUES(c,'M','m',0,'');
 INSERT INTO drops(brand_id,title,description,slug,use_banner,status,release_at) VALUES(b,'Drop','','drop-'||i,false,'scheduled',now()) RETURNING id INTO d;
 INSERT INTO drop_products(drop_id,brand_id,status,product_id,position,preview_name) VALUES(d,b,'scheduled',p,1,'Product');
 END LOOP;END $$`)
	entered := make(chan struct{}, 1)
	unblock := make(chan struct{})
	completed := make(chan int64, 40)
	stopped := make(chan struct{}, 2)
	work, stop := context.WithCancel(ctx)
	defer stop()
	store := observedDrops{Management: postgresql.NewManagement(f.db), claimed: func(c context.Context, k usecase.DueDrop) {
		if k.ID == d.ID {
			entered <- struct{}{}
			select {
			case <-unblock:
			case <-c.Done():
			}
		}
	}, finished: func(id int64) { completed <- id }}
	for range 2 {
		go func() {
			usecase.NewDrops(f.m, store).Run(work, func(id int64, err error) { t.Error(id, err) })
			stopped <- struct{}{}
		}()
	}
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("no worker claimed first job")
	}
	seen := map[int64]bool{}
	for range 34 {
		select {
		case id := <-completed:
			if seen[id] || id == d.ID {
				t.Fatal(id)
			}
			seen[id] = true
		case <-ctx.Done():
			t.Fatal("blocked independent brand", len(seen))
		}
	}
	stop()
	exec(t, f.db, "CREATE TABLE drop_marker AS SELECT clock_timestamp() AS ts")
	close(unblock)
	for range 2 {
		select {
		case <-stopped:
		case <-ctx.Done():
			t.Fatal("shutdown timeout")
		}
	}
	if len(completed) != 1 || <-completed != d.ID {
		t.Fatal("lost in-flight job")
	}
	var n int
	pvmCheck(t, f.db.Get(&n, "SELECT count(*) FROM drops WHERE status='released' AND version IN (2,3) AND (id<>$1 OR released_at>=(SELECT ts FROM drop_marker))", d.ID))
	if n != 35 {
		t.Fatal(n)
	}
}

func TestDropWorkerRollbackAndConcurrentChanges(t *testing.T) {
	f, s, d := dropFixture(t)
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	d, e := s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	pvmCheck(t, e)
	exec(t, f.db, "UPDATE drops SET release_at=now()-interval '1 minute'")
	var rev int64
	pvmCheck(t, f.db.Get(&rev, "SELECT revision FROM catalog_search_revision"))
	exec(t, f.db, `CREATE FUNCTION fail_after_write() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'rollback'; END $$;
 CREATE CONSTRAINT TRIGGER fail_after_write AFTER UPDATE ON products DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_after_write()`)
	repo := postgresql.NewManagement(f.db)
	work, stop := context.WithCancel(ctx)
	defer stop()
	store := observedDrops{Management: repo, finished: func(int64) { stop() }}
	usecase.NewDrops(f.m, store).Run(work, func(_ int64, e error) {
		if usecase.DropErrorCode(e) != "storage" {
			t.Error(e)
		}
	})
	var intact bool
	pvmCheck(t, f.db.Get(&intact, `SELECT d.last_error='storage' AND d.attempt_count=1 AND d.status='scheduled' AND p.status='draft'
 AND dp.reserved_id=p.id AND r.revision=$1 FROM drops d JOIN drop_products dp ON dp.drop_id=d.id JOIN products p ON p.id=dp.product_id CROSS JOIN catalog_search_revision r`, rev))
	if !intact {
		t.Fatal("partial publication")
	}
	exec(t, f.db, "DROP TRIGGER fail_after_write ON products; UPDATE drops SET next_attempt_at=now()")
	// Concurrent parent locks must not consume an attempt.
	lock, e := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, e)
	defer lock.Rollback()
	_, e = lock.ExecContext(ctx, "UPDATE brands SET status='suspended'")
	pvmCheck(t, e)
	id, e := repo.ProcessDueDrop(ctx, func(context.Context, usecase.DueDrop, usecase.ManagementTx, entities.BrandStatus) error {
		return errors.New("locked brand claimed")
	})
	pvmCheck(t, e)
	if id != 0 {
		t.Fatal(id)
	}
	pvmCheck(t, lock.Commit())
	if !errors.Is(s.Release(ctx, usecase.DueDrop{ID: d.ID, BrandID: f.brand}), usecase.ErrDropBrandInactive) {
		t.Fatal("stale brand")
	}
	exec(t, f.db, "UPDATE brands SET status='active'")
	lock, e = f.db.BeginTxx(ctx, nil)
	pvmCheck(t, e)
	defer lock.Rollback()
	_, e = lock.ExecContext(ctx, "UPDATE products SET price_kopecks=0")
	pvmCheck(t, e)
	result := make(chan error, 1)
	go func() { result <- s.Release(ctx, usecase.DueDrop{ID: d.ID, BrandID: f.brand}) }()
	for {
		var blocked bool
		pvmCheck(t, lock.GetContext(ctx, &blocked, "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid)))"))
		if blocked {
			break
		}
	}
	pvmCheck(t, lock.Commit())
	if !errors.Is(<-result, entities.ErrNotReady) {
		t.Fatal("stale product")
	}
	exec(t, f.db, "UPDATE products SET price_kopecks=10000")
	// The release timestamp must follow the lock wait and the last product read.
	lock, e = f.db.BeginTxx(ctx, nil)
	pvmCheck(t, e)
	defer lock.Rollback()
	_, e = lock.ExecContext(ctx, "SELECT id FROM product_variants FOR UPDATE")
	pvmCheck(t, e)
	go func() { result <- s.Release(ctx, usecase.DueDrop{ID: d.ID, BrandID: f.brand}) }()
	for {
		var blocked bool
		pvmCheck(t, lock.GetContext(ctx, &blocked, "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid)))"))
		if blocked {
			break
		}
	}
	var marker time.Time
	pvmCheck(t, lock.GetContext(ctx, &marker, "SELECT clock_timestamp()"))
	pvmCheck(t, lock.Commit())
	pvmCheck(t, <-result)
	final, e := s.Detail(ctx, f.owner, f.brand, d.ID)
	pvmCheck(t, e)
	if final.ReleasedAt == nil || final.ReleasedAt.Before(marker) || final.Attempts != 0 {
		t.Fatal(final)
	}
}

func TestDropR1UpgradeScheduled(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "046_drop_release_media.sql")
	f := seedPVMFixture(t, db, false)
	exec(t, db, "UPDATE brands SET status='active',description='Active brand',logo_url='https://example.com/logo.jpg'")
	exec(t, db, `WITH d AS (INSERT INTO drops(brand_id,title,description,slug,use_banner,status,release_at)
 VALUES($1,'Legacy','','legacy',false,'scheduled',now()) RETURNING id)
 INSERT INTO drop_products(drop_id,brand_id,status,product_id,position,preview_name)
 SELECT id,$1,'scheduled',$2,1,'Original teaser' FROM d`, f.brand, f.product)
	migrate(t, db)
	repo := postgresql.NewManagement(db)
	items, e := repo.PublicDrops(t.Context(), usecase.DropQuery{Slug: "legacy", Limit: 1})
	pvmCheck(t, e)
	if len(items) != 1 || len(items[0].Teasers) != 1 || items[0].Teasers[0].Name != "Original teaser" || items[0].Teasers[0].Image != "" {
		t.Fatal(items)
	}
	pvmCheck(t, usecase.NewDrops(f.m, repo).Release(t.Context(), usecase.DueDrop{ID: items[0].ID, BrandID: f.brand}))
}

func TestDropActionsWaitForActiveWorker(t *testing.T) {
	for _, action := range []string{"cancel", "reschedule"} {
		t.Run(action, func(t *testing.T) {
			f, s, d := dropFixture(t)
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			d, e := s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
			pvmCheck(t, e)
			exec(t, f.db, "UPDATE drops SET release_at=now()")
			claimed, proceed, finished := make(chan struct{}), make(chan struct{}), make(chan struct{})
			work, stop := context.WithCancel(ctx)
			defer stop()
			store := observedDrops{Management: postgresql.NewManagement(f.db), claimed: func(_ context.Context, _ usecase.DueDrop) {
				close(claimed)
				select {
				case <-proceed:
				case <-ctx.Done():
				}
			}, finished: func(int64) { stop() }}
			go func() {
				defer close(finished)
				usecase.NewDrops(f.m, store).Run(work, func(_ int64, e error) { t.Error(e) })
			}()
			select {
			case <-claimed:
			case <-ctx.Done():
				t.Fatal("not claimed")
			}
			result := make(chan error, 1)
			go func() {
				_, err := s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: action, Version: d.Version, Fields: d.DropFields})
				result <- err
			}()
			for {
				var waiting bool
				pvmCheck(t, f.db.GetContext(ctx, &waiting, `SELECT EXISTS(SELECT FROM pg_locks WHERE relation='brands'::regclass AND cardinality(pg_blocking_pids(pid))>0)`))
				if waiting {
					break
				}
			}
			close(proceed)
			<-finished
			if e := <-result; !errors.Is(e, usecase.ErrConflict) {
				t.Fatal(e)
			}
			final, e := s.Detail(ctx, f.owner, f.brand, d.ID)
			pvmCheck(t, e)
			if final.Status != "released" || final.Version != d.Version+1 {
				t.Fatal(final)
			}
		})
	}
}
