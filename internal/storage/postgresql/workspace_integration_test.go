package postgresql_test

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"srez/migrations"
)

func TestWorkspaceStaffPolicies(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	ctx := t.Context()
	users := usecase.NewUsers(postgresql.NewUsers(db))
	owner := managedUser(t, users, "workspace_owner")
	staff := managedUser(t, users, "workspace_staff")
	stranger := managedUser(t, users, "workspace_stranger")
	service := usecase.NewManagement(postgresql.NewManagement(db))
	brand, err := service.CreateBrand(ctx, owner, "Workspace", "workspace-brand")
	pvmCheck(t, err)
	foreign, err := service.CreateBrand(ctx, stranger, "Other brand", "workspace-other")
	pvmCheck(t, err)
	id := brand.ID()
	_, err = service.Invite(ctx, owner, id, "workspace_staff", "support")
	pvmCheck(t, err)
	_, err = service.GetBrand(ctx, staff, id)
	if !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("pending membership", err)
	}
	_, err = service.Invitation(ctx, staff, id, true)
	pvmCheck(t, err)
	_, err = service.Products(ctx, staff, id)
	if !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("support products", err)
	}
	product, err := service.CreateProduct(ctx, owner, *draftProduct(t, id))
	pvmCheck(t, err)
	color, err := service.CreateColor(ctx, owner, product.ID(), "Black")
	pvmCheck(t, err)
	variant, err := service.CreateVariant(ctx, owner, product.ID(), color.ID(), "M", 8, "")
	pvmCheck(t, err)
	stock := int64(9)
	_, err = service.ChangeVariant(ctx, staff, product.ID(), color.ID(), variant.ID(), usecase.VariantPatch{Stock: &stock})
	if !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("support changed stock", err)
	}
	_, err = service.EditBrandPage(ctx, staff, id)
	if !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("support Studio", err)
	}
	if err = service.ChangeStaffGrants(ctx, staff, id, staff, []string{"editor"}); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("self escalation", err)
	}
	if err = service.ChangeStaffGrants(ctx, owner, id, owner, []string{"editor"}); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("owner mutation", err)
	}
	if err = service.ChangeStaffGrants(ctx, owner, foreign.ID(), staff, []string{"editor"}); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("foreign grants", err)
	}
	if err = service.ChangeStaffGrants(ctx, owner, id, staff, []string{"owner"}); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatal("ownership grant", err)
	}
	pvmCheck(t, service.ChangeStaffGrants(ctx, owner, id, staff, []string{"support", "editor"}))
	brands, err := service.MyBrands(ctx, staff, false)
	pvmCheck(t, err)
	if len(brands) != 1 || !slices.Equal(brands[0].Grants, []string{"editor", "support"}) {
		t.Fatal(brands)
	}
	permissions := usecase.BrandPermissions(brands[0].Role, brands[0].Grants)
	for _, permission := range []usecase.BrandPermission{"products.manage", "inventory.manage", "studio.edit", "orders.read", "orders.fulfill", "delivery.manage"} {
		if !slices.Contains(permissions, permission) {
			t.Fatal("missing", permission)
		}
	}
	_, err = service.Products(ctx, staff, id)
	pvmCheck(t, err)
	_, err = service.ChangeVariant(ctx, staff, product.ID(), color.ID(), variant.ID(), usecase.VariantPatch{Stock: &stock})
	pvmCheck(t, err)
	initial, err := service.EditBrandPage(ctx, staff, id)
	pvmCheck(t, err)
	draft, err := service.SaveBrandPage(ctx, staff, id, initial.Revision, initial.Draft)
	pvmCheck(t, err)
	if _, err = service.PublishBrandPage(ctx, staff, id, draft.Revision); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("staff publication", err)
	}
	published, err := service.PublishBrandPage(ctx, owner, id, draft.Revision)
	pvmCheck(t, err)
	saved, err := service.SaveBrandPage(ctx, staff, id, published.Revision, published.Draft)
	pvmCheck(t, err)
	if saved.PublishedRevision == nil || *saved.PublishedRevision != *published.PublishedRevision {
		t.Fatal("editor changed published revision")
	}

	// The brand lock orders a committed grant revocation before the concurrent draft write.
	tx, err := db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer tx.Rollback()
	var pid int
	pvmCheck(t, tx.Get(&pid, "SELECT pg_backend_pid()"))
	_, err = tx.ExecContext(ctx, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", id)
	pvmCheck(t, err)
	done := make(chan error, 1)
	go func() { _, err := service.SaveBrandPage(ctx, staff, id, saved.Revision, saved.Draft); done <- err }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var blocked bool
		pvmCheck(t, db.Get(&blocked, "SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE $1=ANY(pg_blocking_pids(a.pid)))", pid))
		if blocked {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("draft write did not wait for the brand lock")
		}
		time.Sleep(10 * time.Millisecond)
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM brand_membership_grants WHERE brand_id=$1 AND user_id=$2 AND grant_name='editor'", id, staff)
	pvmCheck(t, err)
	pvmCheck(t, tx.Commit())
	if err = <-done; !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("lost revocation", err)
	}
	pvmCheck(t, service.Revoke(ctx, owner, id, staff))
	_, err = service.GetBrand(ctx, staff, id)
	if !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("revoked membership", err)
	}
	var audits int
	pvmCheck(t, db.Get(&audits, "SELECT count(*) FROM brand_membership_grant_audit WHERE brand_id=$1 AND actor_user_id=$2 AND target_user_id=$3", id, owner, staff))
	if audits != 3 {
		t.Fatal("missing audit events", audits)
	}
	if _, err = db.Exec("INSERT INTO brand_membership_grants(user_id,brand_id,grant_name) VALUES($1,$2,'support')", owner, id); err == nil {
		t.Fatal("owner grant accepted")
	}
}

func TestWorkspaceUpgradeFrom019(t *testing.T) {
	db := testDB(t)
	exec(t, db, "CREATE TABLE schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())")
	files, err := filepath.Glob(filepath.Join(migrationsDir, "*.sql"))
	pvmCheck(t, err)
	for _, file := range files {
		name := filepath.Base(file)
		if name > "019_sandbox_payments.sql" {
			break
		}
		body, err := os.ReadFile(file)
		pvmCheck(t, err)
		exec(t, db, string(body))
		exec(t, db, "INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)", name, fmt.Sprintf("%x", sha256.Sum256(body)))
	}
	users := usecase.NewUsers(postgresql.NewUsers(db))
	owner := managedUser(t, users, "legacy_owner")
	active := managedUser(t, users, "legacy_active")
	invited := managedUser(t, users, "legacy_invited")
	var brand int64
	pvmCheck(t, db.Get(&brand, "INSERT INTO brands(name,status,created_at,updated_at) VALUES('Legacy workspace','draft',now(),now()) RETURNING id"))
	exec(t, db, "INSERT INTO brand_memberships(user_id,brand_id,role,status,joined_at,created_at,updated_at) VALUES($1,$2,'owner','active',now(),now(),now()),($3,$2,'editor','active',now(),now(),now())", owner, brand, active)
	exec(t, db, "INSERT INTO brand_memberships(user_id,brand_id,role,status,invited_by_user_id,invited_at,created_at,updated_at) VALUES($1,$2,'editor','invited',$3,now(),now(),now())", invited, brand, owner)
	pvmCheck(t, migrations.Apply(t.Context(), db))
	pvmCheck(t, migrations.Apply(t.Context(), db))
	var count int
	pvmCheck(t, db.Get(&count, "SELECT count(*) FROM brand_membership_grants WHERE brand_id=$1 AND grant_name='editor'", brand))
	if count != 2 {
		t.Fatal(count)
	}
	pvmCheck(t, db.Get(&count, "SELECT count(*) FROM brand_memberships WHERE brand_id=$1 AND role='editor'", brand))
	if count != 0 {
		t.Fatal("staff still visible to legacy authorization", count)
	}
	service := usecase.NewManagement(postgresql.NewManagement(db))
	_, err = service.Products(t.Context(), active, brand)
	pvmCheck(t, err)
	_, err = service.Invitation(t.Context(), invited, brand, true)
	pvmCheck(t, err)
	_, err = service.Products(t.Context(), invited, brand)
	pvmCheck(t, err)
}
