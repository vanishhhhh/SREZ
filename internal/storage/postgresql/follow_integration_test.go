package postgresql_test

import (
	"errors"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"testing"
)

func TestPostgresFollowing(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	repo := postgresql.NewBrands(f.db)
	buyer := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "following_buyer")
	check := func(expected int64) {
		t.Helper()
		items, total, mine, err := repo.Directory(ctx, buyer, 0, 0, true, "")
		pvmCheck(t, err)
		if total != expected || mine != expected || int64(len(items)) != expected {
			t.Fatalf("following: %v %v %v", total, mine, items)
		}
		if expected == 1 && (!items[0].Following || items[0].Followers != 1) {
			t.Fatal("incorrect status")
		}
		public, _, _, err := repo.Directory(ctx, 0, f.brand, 0, false, "")
		pvmCheck(t, err)
		if len(public) != 1 || public[0].Following || public[0].Followers != expected {
			t.Fatal("public count")
		}
		page, err := postgresql.NewProducts(f.db).BrowsePublic(ctx, usecase.ProductQuery{FollowingUserID: buyer, Sort: "newest"})
		pvmCheck(t, err)
		if page.Total != expected {
			t.Fatal("wrong feed", page.Total)
		}
	}
	check(0)
	for _, on := range []bool{true, false, true} {
		done := make(chan error, 8)
		for range 8 {
			go func() { done <- repo.SetFollow(ctx, buyer, f.brand, on, nil) }()
		}
		for range 8 {
			pvmCheck(t, <-done)
		}
		if on {
			check(1)
		} else {
			check(0)
		}
	}
	exec(t, f.db, "DELETE FROM users WHERE id=$1", buyer)
	check(0)
	draft, err := f.m.CreateBrand(ctx, f.owner, "Draft", "inactive-draft")
	pvmCheck(t, err)
	if !errors.Is(repo.SetFollow(ctx, f.owner, draft.ID(), true, nil), usecase.ErrBrandNotFound) {
		t.Fatal("draft accepted")
	}
}

func TestPostgresDirectorySearch(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	repo := postgresql.NewBrands(f.db)
	buyer := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "search_buyer")
	exec(t, f.db, `INSERT INTO brands(name,slug,status,description,logo_url,created_at,updated_at)
 SELECT 'Мир   Vale '||i,'vale-'||i,'active','Collection','https://example.com/logo.jpg',now(),now() FROM generate_series(1,25) i`)
	exec(t, f.db, `INSERT INTO brands(name,slug,status,description,logo_url,created_at,updated_at)
 SELECT name,slug,status,'Collection','https://example.com/logo.jpg',now(),now() FROM
 (VALUES ('Мир Vale','exact-vale','active'),('Мир Vale','draft-vale','draft'),('Мир Vale','hidden-vale','suspended'),('100%_\','literal-test','active')) AS v(name,slug,status)`)
	find := func(user, offset int64, q string, total, mine int64, n int) []usecase.FollowBrand {
		t.Helper()
		items, count, subs, err := repo.Directory(ctx, user, 0, offset, user != 0, q)
		pvmCheck(t, err)
		if count != total || subs != mine || len(items) != n {
			t.Fatalf("%q count=%d subs=%d rows=%d", q, count, subs, len(items))
		}
		return items
	}
	first := find(0, 0, "мИР vALE", 26, 0, 24)
	if first[0].Brand.Slug() != "exact-vale" {
		t.Fatal("exact match must precede partial matches")
	}
	second := find(0, 24, "мИР vALE", 26, 0, 2)
	if second[0].Brand.ID() <= first[23].Brand.ID() || second[1].Brand.ID() <= second[0].Brand.ID() {
		t.Fatal("unstable page boundary")
	}
	find(0, 0, "alE", 26, 0, 24)
	find(0, 0, "иР", 26, 0, 24)
	for _, literal := range []string{"%", "_", "\\", "%_\\"} {
		find(0, 0, literal, 1, 0, 1)
	}
	find(0, 0, "missing", 0, 0, 0)
	exec(t, f.db, `UPDATE brands SET name='Мир  Vale' WHERE slug='exact-vale'`)
	if find(0, 0, "мир vale", 26, 0, 24)[0].Brand.Slug() != "exact-vale" {
		t.Fatal("Unicode whitespace broke exact match")
	}
	pvmCheck(t, repo.SetFollow(ctx, buyer, first[0].Brand.ID(), true, nil))
	pvmCheck(t, repo.SetFollow(ctx, buyer, f.brand, true, nil))
	pvmCheck(t, repo.SetFollow(ctx, f.owner, second[0].Brand.ID(), true, nil))
	if find(buyer, 0, "vale", 1, 2, 1)[0].Brand.ID() != first[0].Brand.ID() || find(f.owner, 0, "vale", 1, 1, 1)[0].Brand.ID() != second[0].Brand.ID() {
		t.Fatal("subscriptions leaked")
	}
	find(buyer, 0, "missing", 0, 2, 0)
	find(buyer, 0, "", 2, 2, 2)
}
