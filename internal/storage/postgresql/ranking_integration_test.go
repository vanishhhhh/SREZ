package postgresql_test

import (
	"testing"
	"time"

	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestRankingUpgradeAndLifetime(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "058_")
	exec(t, db, `INSERT INTO brands(name,slug,status,created_at,updated_at) VALUES('Legacy','old-brand','active',now(),now());
 INSERT INTO products(brand_id,name,status,price_kopecks,created_at,updated_at)
 SELECT id,s,s,10000,now()-interval '180 days',now() FROM brands CROSS JOIN unnest(ARRAY['draft','published','hidden']) s`)
	migrate(t, db)
	migrate(t, db)
	var n int
	check := func(sql string, want int) {
		t.Helper()
		if err := db.Get(&n, sql); err != nil || n != want {
			t.Fatalf("%s: got %d want %d err %v", sql, n, want, err)
		}
	}
	check(`SELECT count(*) FROM products WHERE first_published_at=created_at`, 2)
	check(`SELECT count(*) FROM products WHERE name='draft' AND first_published_at IS NULL`, 1)
	exec(t, db, `UPDATE brands SET status='draft'; UPDATE brands SET status='active';`)
	check(`SELECT count(*) FROM brands WHERE first_activated_at IS NULL`, 1)
	exec(t, db, `UPDATE products SET status='published' WHERE name='draft';
 INSERT INTO brands(name,slug,status,created_at,updated_at) VALUES('New','new-brand','active',now(),now())`)
	check(`SELECT count(*) FROM products WHERE first_published_at>created_at`, 1)
	var published, activated time.Time
	pvmCheck(t, db.Get(&published, `SELECT first_published_at FROM products WHERE name='draft'`))
	pvmCheck(t, db.Get(&activated, `SELECT first_activated_at FROM brands WHERE slug='new-brand'`))
	exec(t, db, `UPDATE products SET status='draft',description='changed',first_published_at=now();
 UPDATE products SET status='published'; UPDATE brands SET status='draft',first_activated_at=now();
 UPDATE brands SET status='active'`)
	var after time.Time
	pvmCheck(t, db.Get(&after, `SELECT first_published_at FROM products WHERE name='draft'`))
	if !after.Equal(published) {
		t.Fatal("republish refreshed product")
	}
	pvmCheck(t, db.Get(&after, `SELECT first_activated_at FROM brands WHERE slug='new-brand'`))
	if !after.Equal(activated) {
		t.Fatal("reactivation refreshed brand")
	}
	check(`SELECT count(*) FROM products WHERE first_published_at=created_at`, 2)
}

func TestRankingPublicPages(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	seed(t, db)
	repo := postgresql.NewProducts(db)
	q := usecase.ProductQuery{Sort: "recommended", Limit: 1}
	get := func(total int64) int64 {
		t.Helper()
		page, err := repo.BrowsePublic(t.Context(), q)
		if err != nil || page.Total != total || len(page.Items) != min(1, int(total)) {
			t.Fatalf("%+v %v", page, err)
		}
		if total == 0 {
			return 0
		}
		return page.Items[0].Product.ID()
	}
	first := get(2)
	q.Page = 2
	second := get(2)
	if first == second || get(2) != second {
		t.Fatal("overlapping or unstable pages")
	}
	q.Page = 1
	if get(2) != first {
		t.Fatal("unstable page")
	}
	q.Search = "Студия"
	get(1)
	q.Search = ""
	q.Size = "L"
	get(0)
	q.Size = "M"
	get(2)
	q.Color = "Белый"
	get(0)
	q.Size = "One Size"
	get(2)
	q.Color = ""
	q.Size = ""
	exec(t, db, "UPDATE brands SET status='suspended'")
	get(0)
}

func TestRankingPublicationOrder(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	seed(t, db)
	// A draft created earlier than the seeded items goes live last.
	exec(t, db, `INSERT INTO products(brand_id,name,category,materials,description,price_kopecks,status,created_at,updated_at)
 SELECT brand_id,'Late release',category,materials,description,price_kopecks,'draft',created_at-interval '60 days',now() FROM products ORDER BY id LIMIT 1;
 UPDATE products SET status='published' WHERE name='Late release'`)
	repo := postgresql.NewProducts(db)
	for _, sort := range []string{"newest", "oldest"} {
		page, err := repo.BrowsePublic(t.Context(), usecase.ProductQuery{Sort: sort})
		pvmCheck(t, err)
		if len(page.Items) != 3 {
			t.Fatal(page.Total)
		}
		index := 0
		if sort == "oldest" {
			index = 2
		}
		if page.Items[index].Product.Name() != "Late release" {
			t.Fatal(sort, "ordered by draft creation")
		}
	}
}

func TestRankingQualityUpgradeAndConcurrentWrites(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "059_")
	seed(t, db)
	migrate(t, db)
	var id int64
	pvmCheck(t, db.Get(&id, "SELECT id FROM products WHERE category='tshirt'"))
	check := func(words int, material bool) {
		t.Helper()
		var ok bool
		pvmCheck(t, db.Get(&ok, "SELECT catalog_words=$2 AND catalog_material=$3 FROM products WHERE id=$1", id, words, material))
		if !ok {
			t.Fatalf("expected words=%d material=%t", words, material)
		}
	}
	check(3, true)
	tx := db.MustBegin()
	defer tx.Rollback()
	tx.MustExec("UPDATE products SET description='',materials='{}' WHERE id=$1", id)
	check(3, true)
	pvmCheck(t, tx.Rollback())
	check(3, true)
	// Concurrent partial edits must derive both signals from the final row.
	start := make(chan struct{})
	done := make(chan error, 2)
	for _, query := range []string{"UPDATE products SET description='Синий лён' WHERE id=$1", "UPDATE products SET materials='{}' WHERE id=$1"} {
		go func() { <-start; _, err := db.ExecContext(t.Context(), query, id); done <- err }()
	}
	close(start)
	for range 2 {
		pvmCheck(t, <-done)
	}
	check(2, false)
	exec(t, db, "UPDATE products SET name='Синий' WHERE id=$1", id)
	check(1, false)
	if _, err := db.Exec("UPDATE products SET catalog_words=100 WHERE id=$1", id); err == nil {
		t.Fatal("generated signal was writable")
	}
}
