package postgresql

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"srez/internal/usecase"
)

type rankRow struct {
	ID                                                  int64
	Brand                                               int64        `db:"brand_id"`
	Published                                           time.Time    `db:"first_published_at"`
	Activated                                           sql.NullTime `db:"first_activated_at"`
	Quality, Freshness, Discovery, Base, Penalty, Score float64
	Available                                           int
}

var evaluation = time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)

// Transaction-local tables let us vary historical dates without changing
// production triggers or exposing a clock override through the catalog API.
func rankFixture(t *testing.T, size int) *sqlx.Tx {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires TEST_DATABASE_URL")
	}
	db, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	tx := db.MustBegin()
	t.Cleanup(func() { tx.Rollback() })
	schema := fmt.Sprintf("rank_fixture_%d", time.Now().UnixNano())
	tx.MustExec("CREATE SCHEMA " + schema + ";SET LOCAL search_path=" + schema + "; SET LOCAL jit=off")
	tx.MustExec(`
 CREATE TEMP TABLE brands(id bigint PRIMARY KEY,status text,name text,slug text,first_activated_at timestamptz);
 CREATE TEMP TABLE products(id bigint PRIMARY KEY,brand_id bigint,name text,description text,materials text[],status text,first_published_at timestamptz,created_at timestamptz,updated_at timestamptz,price_kopecks bigint,category text);
 CREATE TEMP TABLE product_colors(id bigint PRIMARY KEY,product_id bigint);
 CREATE TEMP TABLE product_color_images(product_color_id bigint,url text,media_id bigint);
 CREATE TEMP TABLE product_variants(product_color_id bigint,stock bigint);
 CREATE TEMP TABLE media_assets(id bigint PRIMARY KEY,state text,image_digest bytea);
 CREATE INDEX ON product_colors(product_id);
 CREATE INDEX ON product_color_images(product_color_id);
 CREATE INDEX ON product_variants(product_color_id);`)
	migration, err := os.ReadFile("../../../migrations/059_catalog_quality.sql")
	if err != nil {
		t.Fatal(err)
	}
	tx.MustExec(string(migration))
	tx.MustExec(`INSERT INTO brands SELECT i,'active','Brand '||i,'b-'||i,
 $1::timestamptz- (ARRAY[400,2,14,30,55,80,120,180,240,365,520,NULL])[i]*interval '1 day'
 FROM generate_series(1,12) i`, evaluation)
	tx.MustExec(`INSERT INTO products(id,brand_id,name,description,materials,status,first_published_at,created_at,updated_at,price_kopecks,category)
 SELECT i,b.id,'Jacket',CASE WHEN i%7=0 THEN '' WHEN i%3=0 THEN 'Soft denim straight cut' ELSE 'Soft denim straight cut with pockets and long sleeves' END,
 CASE WHEN i%5=0 THEN '{}' ELSE '{cotton}' END::text[],'published',published,
 published-(i*17%83)*interval '1 day',published,10000,'outerwear'
 FROM generate_series(1,$2::int) i JOIN brands b ON b.id=CASE WHEN i%2=0 THEN 1 ELSE 2+(i/2)%11 END
 CROSS JOIN LATERAL (SELECT $1::timestamptz - ((i*37+i/13)%181)*interval '1 day' AS raw_date) r
 CROSS JOIN LATERAL (SELECT greatest(r.raw_date,b.first_activated_at) AS published) d`, evaluation, size)
	tx.MustExec(`INSERT INTO product_colors SELECT id,id FROM products;
 INSERT INTO product_variants SELECT id,CASE WHEN (id+id/19)%4=1 THEN 0 ELSE 1 END FROM products;
 INSERT INTO product_color_images SELECT id,'https://example.test/'||id||'/'||n,NULL FROM products CROSS JOIN LATERAL generate_series(1,1+((id*7+id/11)%6)::int) n;
 ANALYZE products; ANALYZE brands; ANALYZE product_colors; ANALYZE product_variants; ANALYZE product_color_images; ANALYZE media_assets;`)
	return tx
}

func ranks(t *testing.T, tx *sqlx.Tx, q usecase.ProductQuery, c usecase.RankingConfig) []rankRow {
	t.Helper()
	stmt, args, err := rankedCatalog(q, c, evaluation, true)
	if err != nil {
		t.Fatal(err)
	}
	var rows []rankRow
	if err = tx.Select(&rows, stmt, args...); err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestRankingFactors(t *testing.T) {
	tx := rankFixture(t, 7)
	cfg := usecase.EditorialRanking()
	cfg.Quality, cfg.Freshness, cfg.Discovery, cfg.Availability = .315, .303, .27, .112
	cfg.WordCap, cfg.FreshDays = 8, 30 // Original R2 control.
	q := usecase.ProductQuery{Page: 1, Limit: 7, Sort: "recommended"}
	tx.MustExec(`UPDATE products SET brand_id=id,first_published_at=$1::timestamptz-(ARRAY[0,7,14,30,60,90,180])[id]*interval '1 day'`, evaluation)
	tx.MustExec(`UPDATE brands b SET first_activated_at=p.first_published_at FROM products p WHERE p.id=b.id;
 DELETE FROM product_color_images;
 UPDATE products SET materials='{}',description='Jacket jacket 123 аааааа';
 UPDATE product_variants SET stock=1;
 INSERT INTO media_assets SELECT i,'ready',decode(repeat('ab',32),'hex') FROM generate_series(1,5) i;
 INSERT INTO product_color_images SELECT 1,NULL,id FROM media_assets;
 INSERT INTO product_color_images SELECT 2,'https://example.test/x?'||i,NULL FROM generate_series(1,6)i;
 INSERT INTO product_color_images SELECT 3,'https://example.test/'||i,NULL FROM generate_series(1,9)i;
 UPDATE products SET materials='{хлопок}',description='Плотная ткань прямой крой карманы мягкие швы широкие рукава' WHERE id=3;
 UPDATE products SET description=repeat('denim ',80) WHERE id=4;`)
	factors := ranks(t, tx, q, cfg)
	if len(factors) != 7 {
		t.Fatal("missing age samples")
	}
	for _, r := range factors {
		days := []float64{0, 7, 14, 30, 60, 90, 180}[r.ID-1]
		want := []float64{.35, .35, 1, .25 / 8, 0, 0, 0}[r.ID-1]
		if math.Abs(r.Quality-want) > 1e-8 || math.Abs(r.Freshness-math.Exp2(-days/30)) > 1e-8 || math.Abs(r.Discovery-math.Exp2(-days/60)) > 1e-8 || r.Available != 1 || r.Base < 0 || r.Base > 1 {
			t.Errorf("day %g: %+v", days, r)
		}
	}
	tx.MustExec(`UPDATE brands SET first_activated_at=NULL; UPDATE products SET brand_id=1; UPDATE product_variants SET stock=1000000;`)
	rows := ranks(t, tx, q, cfg)
	for _, r := range rows {
		if r.Discovery != 0 || r.Penalty != 0 || r.Available != 1 {
			t.Fatal(r)
		}
	}
	tx.MustExec(`UPDATE product_variants SET stock=1`)
	if !reflect.DeepEqual(rows, ranks(t, tx, q, cfg)) {
		t.Fatal("stock quantity changed rank")
	}
}

func TestRankingDiversityAndPagination(t *testing.T) {
	tx := rankFixture(t, 120)
	cfg := usecase.EditorialRanking()
	q := usecase.ProductQuery{Page: 1, Limit: 48, Sort: "recommended"}
	tx.MustExec(`UPDATE products SET first_published_at='2026-12-27 00:00:00+00',description='',materials='{}';
 UPDATE brands SET first_activated_at=NULL; UPDATE product_variants SET stock=1; DELETE FROM product_color_images`)
	all := ranks(t, tx, q, cfg)
	brands := map[int64]bool{}
	for _, r := range all[:12] {
		brands[r.Brand] = true
	}
	if len(brands) != 12 || all[12].Penalty <= 0 {
		t.Fatal("diversity not applied")
	}
	q.Limit = 12
	for i := range 4 {
		q.Page = int64(i + 1)
		if !reflect.DeepEqual(all[i*12:i*12+12], ranks(t, tx, q, cfg)) {
			t.Fatal("unstable page", i)
		}
	}
	q.Page = 1
	cfg.Diversity = 0
	for i, r := range ranks(t, tx, q, cfg) {
		if r.ID != int64(i+1) {
			t.Fatal("tie order", r)
		}
	}
}

// Run with -v for the first 48 rows and EXPLAIN ANALYZE. No public endpoint.
func TestRankingComparison(t *testing.T) {
	if NewProducts(nil).WithCatalogIndex(nil).ranking != usecase.EditorialRanking() {
		t.Fatal("catalog default must be Editorial Balanced")
	}
	for _, scenario := range []string{"original", "even", "young-heavy", "older-quality", "scarce-older"} {
		t.Run(scenario, func(t *testing.T) {
			tx := rankFixture(t, 2400)
			switch scenario {
			case "even", "older-quality", "scarce-older":
				tx.MustExec(`UPDATE brands SET first_activated_at=$1::timestamptz-(90+id*15)*interval '1 day'`, evaluation)
				tx.MustExec(`UPDATE products SET brand_id=1+(id+id/37)%12`)
			case "young-heavy":
				tx.MustExec(`UPDATE brands SET first_activated_at=$1::timestamptz-id*interval '3 days' WHERE id<=8`, evaluation)
				tx.MustExec(`UPDATE products SET brand_id=CASE WHEN id%10<7 THEN 1 ELSE 2+(id/10)%11 END`)
			}
			if scenario != "original" {
				tx.MustExec(`UPDATE products p SET first_published_at=greatest(b.first_activated_at,$1::timestamptz-((p.id*37+p.id/13)%181)*interval '1 day') FROM brands b WHERE b.id=p.brand_id`, evaluation)
				tx.MustExec(`UPDATE products SET created_at=first_published_at-(id*17%83)*interval '1 day'; ANALYZE products`)
			}
			q := usecase.ProductQuery{Page: 1, Limit: 48, Sort: "recommended"}
			if scenario == "older-quality" || scenario == "scarce-older" {
				// Complete cards compete with one-photo releases aged 0–14 days.
				// Vary both scarcity and age of the complete cohort.
				stride, firstDay, span, material := 10, 31, 75, false
				if scenario == "scarce-older" {
					stride, firstDay, span, material = 50, 61, 45, true
				}
				tx.MustExec(`UPDATE products SET first_published_at=$1::timestamptz-
 (CASE WHEN id%$2=0 THEN $3::int+(id/$2)%$4 ELSE id%15 END)*interval '1 day',
 description=CASE WHEN id%$2=0 THEN 'Soft denim straight cut with pockets and long sleeves side seams contrast stitching' ELSE '' END,
 materials=CASE WHEN id%$2=0 OR $5 THEN '{cotton}' ELSE '{}' END::text[]`, evaluation, stride, firstDay, span, material)
				tx.MustExec(`UPDATE products SET created_at=first_published_at; DELETE FROM product_color_images`)
				tx.MustExec(`INSERT INTO product_color_images SELECT i,'https://example.test/'||i||'/'||n,NULL
 FROM generate_series(1,2400) i CROSS JOIN LATERAL generate_series(1,CASE WHEN i%$1=0 THEN 4 ELSE 1 END)n`, stride)
				tx.MustExec(`ANALYZE products; ANALYZE product_color_images`)
			}
			for _, profile := range []struct {
				name             string
				q, f, d, a, days float64
			}{
				{"A", .315, .303, .27, .112, 30}, {"B", .45, .25, .15, .15, 30}, {"C", .25, .25, .35, .15, 30}, {"D", .25, .45, .15, .15, 30},
				{"E30", .4, .3, .15, .15, 30}, {"E60", .4, .3, .15, .15, 60}, {"E90", .4, .3, .15, .15, 90},
				{"newest", .315, .303, .27, .112, 30},
			} {
				name := profile.name
				cfg := usecase.EditorialRanking()
				cfg.Quality, cfg.Freshness, cfg.Discovery, cfg.Availability, cfg.FreshDays = profile.q, profile.f, profile.d, profile.a, profile.days
				stmt, args, err := rankedCatalog(q, cfg, evaluation, false)
				if err != nil {
					t.Fatal(err)
				}
				var rows []rankRow
				if name == "newest" {
					// Compare with the pre-R2 creation-date order, using identical factor inputs.
					stmt = "SELECT " + productColumns + ",b.name AS brand_name,b.slug AS brand_slug" + publicProducts + " ORDER BY p.created_at DESC,p.id DESC LIMIT 48"
					args = nil
					var ids []int64
					if err := tx.Select(&ids, "SELECT p.id"+publicProducts+" ORDER BY p.created_at DESC,p.id DESC LIMIT 48"); err != nil {
						t.Fatal(err)
					}
					q2 := q
					q2.ProductIDs = ids
					byID := make(map[int64]rankRow, len(ids))
					for _, r := range ranks(t, tx, q2, cfg) {
						byID[r.ID] = r
					}
					for _, id := range ids {
						r, ok := byID[id]
						if !ok {
							t.Fatal("missing newest product", id)
						}
						r.Penalty = 0
						r.Score = 0
						rows = append(rows, r)
					}
				} else {
					rows = ranks(t, tx, q, cfg)
				}
				if len(rows) != 48 {
					t.Fatal(name, len(rows))
				}
				data, err := json.Marshal(rows)
				if err != nil {
					t.Fatal(err)
				}
				t.Logf("ROWS %s-%s %s", scenario, name, data)
				logPlan(t, tx, scenario+"-"+name, stmt, args)
			}
		})
	}
}

func logPlan(t *testing.T, tx *sqlx.Tx, name, stmt string, args []any) {
	var plan []string
	if err := tx.Select(&plan, "EXPLAIN (ANALYZE,BUFFERS) "+stmt, args...); err != nil {
		t.Fatal(err)
	}
	for _, line := range plan {
		t.Logf("PLAN %s %s", name, line)
	}
}

func TestRankingLargeSelection(t *testing.T) {
	tx := rankFixture(t, 20000)
	q := usecase.ProductQuery{Page: 2, Limit: 24, Sort: "recommended"}
	stmt, args, err := rankedCatalog(q, usecase.EditorialRanking(), evaluation, false)
	if err != nil {
		t.Fatal(err)
	}
	logPlan(t, tx, "large", stmt, args)
}

func TestRankingAvailability(t *testing.T) {
	tx := rankFixture(t, 2400)
	cfg := usecase.EditorialRanking()
	q := usecase.ProductQuery{Page: 1, Limit: 48, Sort: "recommended"}
	tx.MustExec(`UPDATE product_variants v SET stock=CASE WHEN p.first_published_at >= $1::timestamptz-interval '30 days' THEN 0 ELSE 1 END
 FROM products p WHERE p.id=v.product_color_id`, evaluation)
	rows := ranks(t, tx, q, cfg)
	var stocked int
	for i, r := range rows {
		stocked += r.Available
		if (i+1)%12 == 0 && stocked < 9*((i+1)/12) {
			t.Fatal("availability guard failed", i, stocked)
		}
		if i == 11 || i == 23 || i == 47 {
			t.Logf("STRESS top=%d stocked=%d", i+1, stocked)
		}
	}
	tx.MustExec(`UPDATE product_variants SET stock=1`)
	stockedRows := ranks(t, tx, q, cfg)
	if len(stockedRows) != 48 || len(rows) != 48 {
		t.Fatal("missing items")
	}
	for i, r := range stockedRows {
		if r.Available != 1 || (i > 0 && r.Score > stockedRows[i-1].Score) {
			t.Fatal("unexpected availability or sort")
		}
	}
	tx.MustExec(`UPDATE product_variants SET stock=0`)
	soldOut := ranks(t, tx, q, cfg)
	if len(soldOut) != 48 {
		t.Fatal("sold out items hidden")
	}
	for i, r := range soldOut {
		if r.Available != 0 || stockedRows[i].ID != r.ID || math.Abs(stockedRows[i].Base-r.Base-cfg.Availability) > 1e-8 {
			t.Fatal("sold out visibility or weight", r)
		}
	}
}

func TestRankingGuardAcrossPages(t *testing.T) {
	tx := rankFixture(t, 109)
	cfg := usecase.EditorialRanking()
	q := usecase.ProductQuery{Page: 1, Limit: 100, Sort: "recommended"}
	for _, pattern := range []string{"id%2=0", "id%17=0", "id>12 AND id<90", "id%11!=0", "false", "true"} {
		t.Run(pattern, func(t *testing.T) {
			tx.MustExec("UPDATE product_variants SET stock=(" + strings.ReplaceAll(pattern, "id", "product_color_id") + ")::int")
			raw := cfg
			raw.MinAvailable = 0
			read := func(c usecase.RankingConfig, limit int) []rankRow {
				query := q
				query.Limit = limit
				var rows []rankRow
				for ; query.Page <= 111; query.Page++ {
					chunk := ranks(t, tx, query, c)
					rows = append(rows, chunk...)
					if len(chunk) < limit {
						break
					}
				}
				return rows
			}
			// Independent reference: walk original order, extracting the next
			// available item only if the block has no sold-out slots left.
			remaining := read(raw, 100)
			var want []rankRow
			sold := 0
			for len(remaining) > 0 {
				if len(want)%cfg.BlockSize == 0 {
					sold = 0
				}
				i := 0
				if sold >= cfg.BlockSize-cfg.MinAvailable {
					for j, r := range remaining {
						if r.Available == 1 {
							i = j
							break
						}
					}
				}
				r := remaining[i]
				sold += 1 - r.Available
				want = append(want, r)
				remaining = append(remaining[:i], remaining[i+1:]...)
			}
			if len(want) != 109 {
				t.Fatal(len(want))
			}
			for _, limit := range []int{5, 12, 17, 24, 100} {
				got := read(cfg, limit)
				if !reflect.DeepEqual(got, want) {
					t.Fatalf("limit %d: unexpected stable merge", limit)
				}
			}
		})
	}
}

func TestRankingDescriptionThresholds(t *testing.T) {
	tx := rankFixture(t, 6)
	tx.MustExec(`DELETE FROM product_color_images; UPDATE products SET materials='{}', description=CASE id
 WHEN 1 THEN 'Льняная рубашка прямого кроя с потайной застёжкой'
 WHEN 2 THEN 'Лёгкая льняная рубашка прямого кроя с потайной застёжкой длинными рукавами боковыми разрезами манжетами карманом отложным воротником мягкими швами'
 WHEN 3 THEN repeat('слово ',80)
 WHEN 4 THEN 'ааааа вввввв 11111 !!! Jacket'
 WHEN 5 THEN 'абвг дежз иклм нопр стуф хцчш щыэю яабв гдеёж зийк лмно прст'
 ELSE '' END`)
	for _, cap := range []int{8, 12, 16} {
		cfg := usecase.EditorialRanking()
		cfg.WordCap = cap
		rows := ranks(t, tx, usecase.ProductQuery{Page: 1, Limit: 6}, cfg)
		if len(rows) != 6 {
			t.Fatal(len(rows))
		}
		for _, r := range rows {
			words := []int{6, 17, 1, 0, 12, 0}[r.ID-1]
			want := .25 * math.Min(1, float64(words)/float64(cap))
			if math.Abs(r.Quality-want) > 1e-8 {
				t.Errorf("card %d cap %d got %g want %g", r.ID, cap, r.Quality, want)
			}
			t.Logf("TEXT %d %d %.5f", r.ID, cap, r.Quality)
		}
	}
}

func TestRankingMediaSignals(t *testing.T) {
	tx := rankFixture(t, 1)
	tx.MustExec(`DELETE FROM product_color_images; UPDATE products SET description='',materials='{}';
 INSERT INTO media_assets VALUES(1,'processing',NULL),(2,'ready',decode('01','hex'));
 INSERT INTO product_color_images VALUES(1,NULL,1)`)
	check := func(n int) {
		t.Helper()
		rows := ranks(t, tx, usecase.ProductQuery{Page: 1, Limit: 1}, usecase.EditorialRanking())
		want := 0.
		if n > 0 {
			want = .35 + .25*float64(n-1)/3
		}
		if len(rows) != 1 || math.Abs(rows[0].Quality-want) > 1e-8 {
			t.Fatalf("want %d images, got %+v", n, rows)
		}
	}
	check(0)
	tx.MustExec("UPDATE media_assets SET state='ready',image_digest=decode('01','hex') WHERE id=1")
	check(1)
	tx.MustExec("INSERT INTO product_colors VALUES(2,1); INSERT INTO product_color_images VALUES(2,NULL,2)")
	check(1)
	tx.MustExec("SAVEPOINT edit; UPDATE media_assets SET image_digest=decode('02','hex') WHERE id=2")
	check(2)
	tx.MustExec("ROLLBACK TO edit")
	check(1)
	tx.MustExec("DELETE FROM product_color_images WHERE product_color_id=2; DELETE FROM product_colors WHERE id=2; UPDATE media_assets SET state='deleted' WHERE id=1")
	check(0)
}
