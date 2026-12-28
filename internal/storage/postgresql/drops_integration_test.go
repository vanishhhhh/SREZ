package postgresql_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"srez/internal/catalogsearch"
	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestDropLifecycle(t *testing.T) {
	f := newPVMFixture(t, false)
	ctx := context.Background()
	desc, logo := "Brand description", "https://example.com/logo.jpg"
	_, err := f.m.ChangeBrand(ctx, f.owner, f.brand, usecase.BrandPatch{Description: &desc, LogoURL: &logo}, "patch")
	pvmCheck(t, err)
	_, err = f.m.ChangeBrand(ctx, f.owner, f.brand, usecase.BrandPatch{}, "publish")
	pvmCheck(t, err)
	p, err := entities.NewProduct(f.brand, "Second Product", "Description", 11000, entities.CategoryHoodie, []string{"cotton"}, time.Now().UTC())
	pvmCheck(t, err)
	p, err = f.m.CreateProduct(ctx, f.owner, *p)
	pvmCheck(t, err)
	c, err := f.m.CreateColor(ctx, f.owner, p.ID(), "Black")
	pvmCheck(t, err)
	_, err = f.m.CreateImage(ctx, f.owner, p.ID(), c.ID(), "https://example.com/front.jpg", nil)
	pvmCheck(t, err)
	_, err = f.m.CreateVariant(ctx, f.owner, p.ID(), c.ID(), "One Size", 1, "")
	pvmCheck(t, err)
	repo := postgresql.NewManagement(f.db)
	svc := usecase.NewDrops(f.m, repo)
	fields := entities.DropFields{Title: "Winter", Slug: "winter", ReleaseAt: time.Now().UTC().Add(time.Hour), ProductIDs: []int64{f.product}}
	create := usecase.DropCommand{Action: "create", Fields: fields}
	if _, err = svc.Change(ctx, f.owner+99, f.brand, 0, create); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal(err)
	}
	d, err := svc.Change(ctx, f.owner, f.brand, 0, create)
	pvmCheck(t, err)
	change := func(action string) {
		t.Helper()
		var e error
		d, e = svc.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: action, Fields: fields, Version: d.Version})
		pvmCheck(t, e)
	}
	create.Fields.Slug = "winter-other"
	if _, err = svc.Change(ctx, f.owner, f.brand, 0, create); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal(err)
	}
	change("cancel")
	d, err = svc.Change(ctx, f.owner, f.brand, 0, create)
	pvmCheck(t, err)
	fields.Slug = "second"
	fields.ProductIDs = []int64{p.ID(), f.product}
	change("edit")
	fields.ProductIDs = []int64{f.product}
	change("edit")
	fields.ProductIDs = []int64{f.product, p.ID()}
	change("edit")
	fields.ProductIDs = []int64{p.ID(), f.product}
	change("edit")
	change("schedule")
	fields.ReleaseAt = fields.ReleaseAt.Add(time.Hour).Truncate(time.Microsecond)
	change("reschedule")
	if _, err = svc.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "cancel", Version: 1}); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal(err)
	}
	key := usecase.DueDrop{ID: d.ID, BrandID: f.brand}
	pvmCheck(t, svc.Release(ctx, key))
	if _, err = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "publish"); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal(err)
	}
	shopping := usecase.NewShopping(postgresql.NewShopping(f.db))
	if _, err = shopping.ChangeCart(ctx, f.owner, f.variant, 1, true); err == nil {
		t.Fatal("draft in cart")
	}
	exec(t, f.db, "INSERT INTO cart_items(user_id,product_variant_id,quantity) VALUES($1,$2,1)", f.owner, f.variant)
	if _, err = usecase.NewOrders(postgresql.NewOrders(f.db)).Checkout(ctx, f.owner); err == nil || count(t, f.db, "orders") != 0 {
		t.Fatal("draft checkout")
	}
	exec(t, f.db, "DELETE FROM cart_items WHERE user_id=$1", f.owner)
	q := usecase.DropQuery{Limit: 10, FollowingUser: f.owner}
	public, err := repo.PublicDrops(ctx, q)
	pvmCheck(t, err)
	if len(public) != 0 {
		t.Fatal(public)
	}
	exec(t, f.db, "INSERT INTO brand_follows(user_id,brand_id) VALUES($1,$2)", f.owner, f.brand)
	public, err = repo.PublicDrops(ctx, q)
	pvmCheck(t, err)
	if len(public) != 1 || len(public[0].Names) != 2 || public[0].Names[0] != p.Name() || !public[0].ReleaseAt.Equal(fields.ReleaseAt.Truncate(time.Microsecond)) {
		t.Fatal(public)
	}
	catalog := postgresql.NewProducts(f.db)
	if endpoint := os.Getenv("TEST_ELASTICSEARCH_URL"); endpoint != "" {
		index, e := catalogsearch.New(endpoint, "", "")
		pvmCheck(t, e)
		catalog = catalog.WithCatalogIndex(index)
	}
	check := func(n int64) {
		t.Helper()
		for _, search := range []string{"", "Product"} {
			page, e := catalog.BrowsePublic(ctx, usecase.ProductQuery{Search: search})
			pvmCheck(t, e)
			if page.Total != n {
				t.Fatalf("catalog %q: %d want %d", search, page.Total, n)
			}
		}
	}
	check(0)
	if detail, e := catalog.GetPublic(ctx, f.product); e != nil || detail != nil {
		t.Fatal("draft detail")
	}
	if e := shopping.AddFavorite(ctx, f.owner, f.product); e == nil {
		t.Fatal("draft favorite")
	}
	exec(t, f.db, "UPDATE drops SET release_at=now()-interval '1 minute' WHERE id=$1", d.ID)
	exec(t, f.db, "UPDATE brands SET status='suspended' WHERE id=$1", f.brand)
	if !errors.Is(svc.Release(ctx, key), usecase.ErrDropBrandInactive) {
		t.Fatal("suspended")
	}
	exec(t, f.db, "UPDATE brands SET status='active' WHERE id=$1", f.brand)
	exec(t, f.db, "UPDATE products SET price_kopecks=0 WHERE id=$1", f.product)
	if svc.Release(ctx, key) == nil {
		t.Fatal("invalid product")
	}
	check(0)
	exec(t, f.db, "UPDATE products SET price_kopecks=10000 WHERE id=$1", f.product)
	exec(t, f.db, `CREATE FUNCTION fail_publication() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.name='PVM Product' AND NEW.status='published' THEN RAISE EXCEPTION 'test rollback'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER fail_publication BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION fail_publication()`)
	if svc.Release(ctx, key) == nil {
		t.Fatal("expected second write failure")
	}
	exec(t, f.db, "DROP TRIGGER fail_publication ON products")
	var stamped int
	pvmCheck(t, f.db.Get(&stamped, "SELECT count(*) FROM products WHERE id=$1 AND first_published_at IS NOT NULL", f.product))
	if stamped != 0 {
		t.Fatal("rolled back release stamped publication")
	}
	check(0)
	keys, err := repo.DueDrops(ctx, 0)
	pvmCheck(t, err)
	if len(keys) != 1 || keys[0] != key {
		t.Fatal(keys)
	}
	results := make(chan error, 4)
	for range 4 {
		go func() {
			results <- usecase.NewDrops(usecase.NewManagement(postgresql.NewManagement(f.db)), repo).Release(ctx, key)
		}()
	}
	for range 4 {
		pvmCheck(t, <-results)
	}
	pvmCheck(t, svc.Release(ctx, key))
	check(2)
	pvmCheck(t, f.db.Get(&stamped, "SELECT count(*) FROM products p JOIN drop_products dp ON dp.product_id=p.id JOIN drops d ON d.id=dp.drop_id WHERE d.id=$1 AND p.first_published_at>=d.released_at", d.ID))
	if stamped != 2 {
		t.Fatal("release did not stamp both products")
	}
	_, err = shopping.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	items, _, err := svc.List(ctx, f.owner, usecase.DropQuery{BrandID: f.brand, Status: "released", Limit: 10}, true)
	pvmCheck(t, err)
	if len(items) != 1 || items[0].Version != d.Version+1 || items[0].ReleasedAt == nil {
		t.Fatal(items)
	}
	d = items[0]
	change("archive")
	check(2)
	_, err = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "unpublish")
	pvmCheck(t, err)
	create.Fields.Slug = "again"
	if _, err = svc.Change(ctx, f.owner, f.brand, 0, create); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal(err)
	}
	public, err = repo.PublicDrops(ctx, q)
	pvmCheck(t, err)
	if len(public) != 0 {
		t.Fatal(public)
	}
}

func TestDropUpgrade(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "045_drops.sql")
	f := seedPVMFixture(t, db, false)
	migrate(t, db)
	var unknown bool
	pvmCheck(t, db.Get(&unknown, "SELECT NOT EXISTS(SELECT FROM drop_eligible_products WHERE product_id=$1) AND EXISTS(SELECT FROM products WHERE id=$1)", f.product))
	if !unknown {
		t.Fatal("legacy draft lost")
	}
	_, err := usecase.NewDrops(f.m, postgresql.NewManagement(db)).Change(context.Background(), f.owner, f.brand, 0, usecase.DropCommand{Action: "create", Fields: entities.DropFields{Title: "Legacy", Slug: "legacy", ReleaseAt: time.Now(), ProductIDs: []int64{f.product}}})
	if !errors.Is(err, usecase.ErrConflict) {
		t.Fatal(err)
	}
}

func TestDropReleaseRaces(t *testing.T) {
	for _, action := range []string{"cancel", "reschedule"} {
		t.Run(action, func(t *testing.T) {
			f := newPVMFixture(t, false)
			ctx := context.Background()
			exec(t, f.db, "UPDATE brands SET status='active',description='Active brand',logo_url='https://example.com/logo.jpg' WHERE id=$1", f.brand)
			s := usecase.NewDrops(f.m, postgresql.NewManagement(f.db))
			fields := entities.DropFields{Title: "Race", Slug: "race", ProductIDs: []int64{f.product}, ReleaseAt: time.Now().UTC().Add(time.Hour)}
			d, e := s.Change(ctx, f.owner, f.brand, 0, usecase.DropCommand{Action: "create", Fields: fields})
			pvmCheck(t, e)
			d, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
			pvmCheck(t, e)
			exec(t, f.db, "UPDATE drops SET release_at=now()-interval '1 minute' WHERE id=$1", d.ID)
			done := make(chan error, 1)
			go func() { done <- s.Release(ctx, usecase.DueDrop{ID: d.ID, BrandID: f.brand}) }()
			_, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: action, Fields: fields, Version: d.Version})
			pvmCheck(t, <-done)
			var state string
			pvmCheck(t, f.db.Get(&state, "SELECT d.status||'/'||p.status FROM drops d JOIN drop_products dp ON dp.drop_id=d.id JOIN products p ON p.id=dp.product_id WHERE d.id=$1", d.ID))
			if errors.Is(e, usecase.ErrConflict) && state == "released/published" {
				return
			}
			pvmCheck(t, e)
			want := "cancelled/draft"
			if action == "reschedule" {
				want = "scheduled/draft"
			}
			if state != want {
				t.Fatal(state)
			}
		})
	}
}

// Stop after the startup scan has drained, without waiting for the ticker.
type startupDropStore struct {
	*postgresql.Management
	stop context.CancelFunc
}

func (s startupDropStore) ProcessDueDrop(ctx context.Context, release usecase.DropRelease) (int64, error) {
	id, err := s.Management.ProcessDueDrop(ctx, release)
	if id != 0 || err != nil {
		s.stop()
	}
	return id, err
}
func TestDropWorkerRestart(t *testing.T) {
	f := newPVMFixture(t, false)
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	exec(t, f.db, "UPDATE brands SET status='active',description='Active brand',logo_url='https://example.com/logo.jpg' WHERE id=$1", f.brand)
	s := usecase.NewDrops(f.m, postgresql.NewManagement(f.db))
	d, e := s.Change(ctx, f.owner, f.brand, 0, usecase.DropCommand{Action: "create", Fields: entities.DropFields{Title: "Restart", Slug: "restart", ProductIDs: []int64{f.product}, ReleaseAt: time.Now().UTC().Add(time.Hour)}})
	pvmCheck(t, e)
	_, e = s.Change(ctx, f.owner, f.brand, d.ID, usecase.DropCommand{Action: "schedule", Version: d.Version})
	pvmCheck(t, e)
	exec(t, f.db, "UPDATE drops SET release_at=now()-interval '1 minute' WHERE id=$1", d.ID)
	repo := postgresql.NewManagement(f.db)
	usecase.NewDrops(usecase.NewManagement(repo), startupDropStore{repo, stop}).Run(ctx, func(id int64, err error) { t.Error(id, err) })
	var state string
	pvmCheck(t, f.db.Get(&state, "SELECT status FROM drops WHERE id=$1", d.ID))
	if state != "released" {
		t.Fatal(state)
	}
}

func TestDropBrandScopeAndRevocation(t *testing.T) {
	f := newPVMFixture(t, false)
	ctx := context.Background()
	staff := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "drop_editor")
	_, e := f.m.Invite(ctx, f.owner, f.brand, "drop_editor", "editor")
	pvmCheck(t, e)
	_, e = f.m.Invitation(ctx, staff, f.brand, true)
	pvmCheck(t, e)
	other, e := f.m.CreateBrand(ctx, f.owner, "Another Brand", "another-brand")
	pvmCheck(t, e)
	s := usecase.NewDrops(f.m, postgresql.NewManagement(f.db))
	create := usecase.DropCommand{Action: "create", Fields: entities.DropFields{Title: "Scoped", Slug: "scoped", ProductIDs: []int64{f.product}, ReleaseAt: time.Now().UTC().Add(time.Hour)}}
	if _, e = s.Change(ctx, f.owner, other.ID(), 0, create); !errors.Is(e, usecase.ErrResourceHidden) {
		t.Fatal(e)
	}
	d, e := s.Change(ctx, staff, f.brand, 0, create)
	pvmCheck(t, e)
	cancel := usecase.DropCommand{Action: "cancel", Version: d.Version}
	if _, e = s.Change(ctx, f.owner, other.ID(), d.ID, cancel); !errors.Is(e, usecase.ErrResourceHidden) {
		t.Fatal(e)
	}
	pvmCheck(t, f.m.ChangeStaffGrants(ctx, f.owner, f.brand, staff, []string{"support"}))
	if _, e = s.Change(ctx, staff, f.brand, d.ID, cancel); !errors.Is(e, usecase.ErrForbidden) {
		t.Fatal(e)
	}
	_, e = s.Change(ctx, f.owner, f.brand, d.ID, cancel)
	pvmCheck(t, e)
}
