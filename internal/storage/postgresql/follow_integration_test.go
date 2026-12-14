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
		items, total, mine, err := repo.Directory(ctx, buyer, 0, 0, true)
		pvmCheck(t, err)
		if total != expected || mine != expected || int64(len(items)) != expected {
			t.Fatalf("following: %v %v %v", total, mine, items)
		}
		if expected == 1 && (!items[0].Following || items[0].Followers != 1) {
			t.Fatal("incorrect status")
		}
		public, _, _, err := repo.Directory(ctx, 0, f.brand, 0, false)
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
