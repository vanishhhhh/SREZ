package postgresql_test

import (
	"errors"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"testing"
)

func TestPostgresBrandQR(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	repo := postgresql.NewBrands(f.db)
	buyer := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "qr_buyer")
	name := "Магазин"
	change := &usecase.QRChange{Name: &name}
	for range 2 {
		_, err := f.m.BrandQR(ctx, f.owner, f.brand, 0, 0, change)
		pvmCheck(t, err)
	}
	rows, err := f.m.BrandQR(ctx, f.owner, f.brand, 0, 0, nil)
	pvmCheck(t, err)
	if len(rows) != 2 || rows[0].Code == rows[1].Code {
		t.Fatal("unique codes")
	}
	qr := rows[0]
	other, err := f.m.CreateBrand(ctx, f.owner, "Another", "qr-other")
	pvmCheck(t, err)
	for _, op := range []*usecase.QRChange{nil, change} {
		if _, err = f.m.BrandQR(ctx, buyer, f.brand, qr.ID, 0, op); !errors.Is(err, usecase.ErrResourceHidden) {
			t.Fatal("nonmember", err)
		}
		if _, err = f.m.BrandQR(ctx, f.owner, other.ID(), qr.ID, 0, op); !errors.Is(err, usecase.ErrResourceHidden) {
			t.Fatal("foreign code", err)
		}
	}
	name = "Касса"
	for _, active := range []bool{false, true} {
		_, err = f.m.BrandQR(ctx, f.owner, f.brand, qr.ID, 0, &usecase.QRChange{Active: &active, Name: &name})
		pvmCheck(t, err)
		_, _, err = repo.ResolveQR(ctx, qr.Code, nil)
		if active != (err == nil) {
			t.Fatal("active", err)
		}
	}
	exec(t, f.db, "UPDATE brands SET slug='qr-updated' WHERE id=$1", f.brand)
	digest := []byte("synthetic")
	brand, slug, err := repo.ResolveQR(ctx, qr.Code, digest)
	pvmCheck(t, err)
	if slug != "qr-updated" || brand != f.brand {
		t.Fatal("slug")
	}
	done := make(chan error, 8)
	for range 8 {
		go func() { done <- repo.SetFollow(ctx, buyer, f.brand, true, digest) }()
	}
	for range 8 {
		pvmCheck(t, <-done)
	}
	pvmCheck(t, repo.SetFollow(ctx, buyer, f.brand, false, nil))
	_, _, err = repo.ResolveQR(ctx, rows[1].Code, []byte("second"))
	pvmCheck(t, err)
	pvmCheck(t, repo.SetFollow(ctx, buyer, f.brand, true, []byte("second")))
	pvmCheck(t, repo.SetFollow(ctx, f.owner, f.brand, true, digest))
	rows, err = f.m.BrandQR(ctx, f.owner, f.brand, 0, 0, nil)
	pvmCheck(t, err)
	if rows[0].Visits != 1 || rows[0].Follows != 1 || rows[1].Follows != 0 || rows[0].Name != name {
		t.Fatal(rows)
	}
}
