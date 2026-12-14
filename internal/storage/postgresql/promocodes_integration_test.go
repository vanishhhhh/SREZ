package postgresql_test

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func pgPromoInput(code string) usecase.PromoCreate {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	return usecase.PromoCreate{Code: code, Name: "Campaign", Terms: entities.PromoTerms{Kind: entities.PromoFixed,
		Value: 500, Scope: entities.PromoAllProducts, StartsAt: start, EndsAt: start.AddDate(20, 0, 0)}}
}

func TestPostgresPromocodeUpgradeFromMain041(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "041_promocode_core.sql")
	ctx := t.Context()
	users := usecase.NewUsers(postgresql.NewUsers(db))
	owner := managedUser(t, users, "promo_upgrade_owner")
	m := usecase.NewManagement(postgresql.NewManagement(db))
	brand, err := m.CreateBrand(ctx, owner, "Promo Brand", "promo-upgrade")
	pvmCheck(t, err)
	product, err := m.CreateProduct(ctx, owner, *draftProduct(t, brand.ID()))
	pvmCheck(t, err)
	migrate(t, db)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	input := pgPromoInput("UPGRADE-01")
	input.Terms.Scope = entities.PromoSelectedProducts
	input.Terms.ProductIDs = []int64{product.ID()}
	p, err := m.CreatePromocode(ctx, owner, brand.ID(), "upgrade-request-01", input)
	pvmCheck(t, err)
	if len(p.Campaign.Terms.ProductIDs) != 1 || p.Campaign.Terms.ProductIDs[0] != product.ID() || p.Campaign.Enabled {
		t.Fatal("upgrade did not preserve catalog or disabled default", p)
	}
}

func TestPostgresPromocodeConcurrencyLimits(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	ctx := t.Context()
	users := usecase.NewUsers(postgresql.NewUsers(db))
	owner := managedUser(t, users, "promo_concurrent_owner")
	otherOwner := managedUser(t, users, "promo_other_concurrent_owner")
	m := usecase.NewManagement(postgresql.NewManagement(db))
	brand, err := m.CreateBrand(ctx, owner, "Promo Brand", "promo-concurrency")
	pvmCheck(t, err)
	foreign, err := m.CreateBrand(ctx, otherOwner, "Other Brand", "other-promo-concurrency")
	pvmCheck(t, err)

	race := func(n int, fn func(int) error) []error {
		start := make(chan struct{})
		out := make([]error, n)
		var wg sync.WaitGroup
		for i := range n {
			wg.Go(func() {
				<-start
				out[i] = fn(i)
			})
		}
		close(start)
		wg.Wait()
		return out
	}
	expect := func(results []error, winners int, isRejected func(error) bool) {
		t.Helper()
		var actual int
		for _, err := range results {
			if err == nil {
				actual++
			} else if !isRejected(err) {
				t.Fatalf("unexpected concurrent rejection: %v", err)
			}
		}
		if actual != winners {
			t.Fatalf("successful requests = %d, want %d", actual, winners)
		}
	}
	expect(race(2, func(i int) error {
		brandID := []int64{brand.ID(), foreign.ID()}[i]
		actorID := []int64{owner, otherOwner}[i]
		code := []string{" Tie-Code ", "tie-code"}[i]
		_, err := m.CreatePromocode(ctx, actorID, brandID, fmt.Sprintf("concurrent-code-%d", i), pgPromoInput(code))
		return err
	}), 1, func(err error) bool { return errors.Is(err, usecase.ErrPromoCodeUnavailable) })

	// Both successful creation and a real global-code collision charge attempts.
	expect(race(12, func(i int) error {
		_, err := m.CreatePromocode(ctx, owner, brand.ID(), fmt.Sprintf("concurrent-rate-%02d", i), pgPromoInput(fmt.Sprintf("RATE-%02d", i)))
		return err
	}), 9, func(err error) bool {
		var rate *usecase.PromoCreateRate
		return errors.As(err, &rate) && rate.RetryAfter > 0 && rate.RetryAfter <= 600
	})

	var existing int
	pvmCheck(t, db.Get(&existing, `SELECT count(*) FROM promocodes WHERE brand_id=$1`, brand.ID()))
	exec(t, db, `INSERT INTO promocodes(brand_id,created_by,code,name,discount_kind,discount_value,scope,starts_at,ends_at,min_eligible_kopecks)
 SELECT $1,$2,'SEED-'||i,'Seed','fixed',1,'all_products',now(),now()+interval '1 day',0
 FROM generate_series(1,$3::integer) AS sequence(i)`, brand.ID(), owner, 199-existing)
	exec(t, db, `UPDATE promocode_create_budgets SET window_ends_at=clock_timestamp()-interval '1 second' WHERE scope='brand' AND subject_id=$1`, brand.ID())
	expect(race(2, func(i int) error {
		_, err := m.CreatePromocode(ctx, owner, brand.ID(), fmt.Sprintf("concurrent-cap-%02d", i), pgPromoInput(fmt.Sprintf("CAP-%02d", i)))
		return err
	}), 1, func(err error) bool { return errors.Is(err, usecase.ErrPromoCampaignCap) })
	pvmCheck(t, db.Get(&existing, `SELECT count(*) FROM promocodes WHERE brand_id=$1`, brand.ID()))
	if existing != 200 {
		t.Fatal("campaign cap exceeded", existing)
	}

	items, _, err := m.Promocodes(ctx, owner, brand.ID(), usecase.PromoQuery{Search: "cap-", Limit: 10})
	pvmCheck(t, err)
	if len(items) != 1 {
		t.Fatal("cap winner missing", items)
	}
	view := items[0]
	expect(race(2, func(i int) error {
		name := fmt.Sprintf("Updated %d", i)
		_, err := m.EditPromocode(ctx, owner, brand.ID(), view.Campaign.ID, view.ETag(), usecase.PromoPatch{Name: &name})
		return err
	}), 1, func(err error) bool { return errors.Is(err, usecase.ErrPromoVersion) })
	var audits int
	pvmCheck(t, db.Get(&audits, `SELECT count(*) FROM promocode_audit WHERE promocode_id=$1`, view.Campaign.ID))
	if audits != 2 {
		t.Fatal("stale edit created an audit row", audits)
	}
}

func TestPostgresPromocodeAuditAndDatabaseGuards(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	ctx := t.Context()
	users := usecase.NewUsers(postgresql.NewUsers(db))
	owner := managedUser(t, users, "promo_audit_owner")
	m := usecase.NewManagement(postgresql.NewManagement(db))
	brand, err := m.CreateBrand(ctx, owner, "Audit Brand", "promo-audit")
	pvmCheck(t, err)
	foreign, err := m.CreateBrand(ctx, owner, "Foreign Brand", "promo-audit-foreign")
	pvmCheck(t, err)
	own, err := m.CreateProduct(ctx, owner, *draftProduct(t, brand.ID()))
	pvmCheck(t, err)
	other, err := m.CreateProduct(ctx, owner, *draftProduct(t, foreign.ID()))
	pvmCheck(t, err)
	input := pgPromoInput("AUDIT-TEST")
	input.Terms.Scope = entities.PromoSelectedProducts
	input.Terms.ProductIDs = []int64{own.ID()}
	exec(t, db, `ALTER TABLE promocode_audit ADD CONSTRAINT fixture_reject_create CHECK(action <> 'create')`)
	if _, err = m.CreatePromocode(ctx, owner, brand.ID(), "test-atomic-create", input); err == nil {
		t.Fatal("creation survived the failed audit")
	}
	for _, table := range []string{"promocodes", "promocode_products", "promocode_audit", "promocode_create_requests", "promocode_create_budgets"} {
		if got := count(t, db, table); got != 0 {
			t.Fatalf("failed creation left %d rows in %s", got, table)
		}
	}
	exec(t, db, `ALTER TABLE promocode_audit DROP CONSTRAINT fixture_reject_create`)
	view, err := m.CreatePromocode(ctx, owner, brand.ID(), "test-atomic-create", input)
	pvmCheck(t, err)
	promoID := view.Campaign.ID
	exec(t, db, `ALTER TABLE promocode_audit ADD CONSTRAINT fixture_reject_edit CHECK(action <> 'edit') NOT VALID`)
	changed := input.Terms
	changed.Scope, changed.ProductIDs = entities.PromoAllProducts, nil
	if _, err = m.EditPromocode(ctx, owner, brand.ID(), promoID, view.ETag(), usecase.PromoPatch{Terms: &changed}); err == nil {
		t.Fatal("edit survived the failed audit")
	}
	read, err := m.Promocode(ctx, owner, brand.ID(), promoID)
	pvmCheck(t, err)
	if read.ETag() != view.ETag() || len(read.Campaign.Terms.ProductIDs) != 1 || count(t, db, "promocode_audit") != 1 {
		t.Fatal("audit rollback failed to restore campaign and selection", read)
	}
	if _, err = db.Exec(`INSERT INTO promocode_products(promocode_id,brand_id,product_id) VALUES($1,$2,$3)`, promoID, brand.ID(), other.ID()); err == nil {
		t.Fatal("database accepted foreign product")
	}
	if _, err = db.Exec(`UPDATE promocodes SET code='NEW-CODE', revision=revision+1 WHERE id=$1`, promoID); err == nil {
		t.Fatal("database allowed code reassignment")
	}
	exec(t, db, `DELETE FROM products WHERE id=$1`, own.ID())
	read, err = m.Promocode(ctx, owner, brand.ID(), promoID)
	pvmCheck(t, err)
	if len(read.Campaign.Terms.ProductIDs) != 0 || read.Campaign.Terms.Scope != entities.PromoSelectedProducts || read.ETag() == view.ETag() {
		t.Fatal("product deletion did not invalidate the selection", read)
	}
	if _, err = m.EditPromocode(ctx, owner, brand.ID(), promoID, view.ETag(), usecase.PromoPatch{Terms: &changed}); !errors.Is(err, usecase.ErrPromoVersion) {
		t.Fatal("pre-delete representation was allowed to write", err)
	}
	exec(t, db, `ALTER TABLE promocode_audit DROP CONSTRAINT fixture_reject_edit`)
	read, err = m.EditPromocode(ctx, owner, brand.ID(), promoID, read.ETag(), usecase.PromoPatch{Terms: &changed})
	pvmCheck(t, err)

	// Exercise the future writer's lock marker without inserting any redemption.
	exec(t, db, `UPDATE promocodes SET terms_locked_at=clock_timestamp(), revision=revision+1 WHERE id=$1`, promoID)
	read, err = m.Promocode(ctx, owner, brand.ID(), promoID)
	pvmCheck(t, err)
	if _, err = m.EditPromocode(ctx, owner, brand.ID(), promoID, read.ETag(), usecase.PromoPatch{Terms: &changed}); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal("locked terms were writable", err)
	}
	if _, err = db.Exec(`UPDATE promocodes SET discount_value=1, revision=revision+1 WHERE id=$1`, promoID); err == nil {
		t.Fatal("database accepted an update to frozen terms")
	}
	if _, err = db.Exec(`UPDATE promocodes SET terms_locked_at=NULL, revision=revision+1 WHERE id=$1`, promoID); err == nil {
		t.Fatal("database released a historical lock marker")
	}
	name := "Rename historical campaign"
	read, err = m.EditPromocode(ctx, owner, brand.ID(), promoID, read.ETag(), usecase.PromoPatch{Name: &name})
	pvmCheck(t, err)
	if read.Campaign.Name != name || read.Campaign.TermsLockedAt == nil {
		t.Fatal("historical rename failed", read)
	}

	selected, err := m.CreateProduct(ctx, owner, *draftProduct(t, brand.ID()))
	pvmCheck(t, err)
	extra, err := m.CreateProduct(ctx, owner, *draftProduct(t, brand.ID()))
	pvmCheck(t, err)
	input.Code = "LOCKED-SCOPE"
	input.Terms.ProductIDs = []int64{selected.ID()}
	scoped, err := m.CreatePromocode(ctx, owner, brand.ID(), "test-locked-scope", input)
	pvmCheck(t, err)
	scopedID := scoped.Campaign.ID
	exec(t, db, `UPDATE promocodes SET terms_locked_at=clock_timestamp(), revision=revision+1 WHERE id=$1`, scopedID)
	if _, err = db.Exec(`INSERT INTO promocode_products(promocode_id,brand_id,product_id) VALUES($1,$2,$3)`, scopedID, brand.ID(), extra.ID()); err == nil {
		t.Fatal("database accepted expansion of locked scope")
	}
	if _, err = db.Exec(`DELETE FROM promocode_products WHERE promocode_id=$1`, scopedID); err == nil {
		t.Fatal("database accepted a direct deletion from locked scope")
	}
	exec(t, db, `DELETE FROM products WHERE id=$1`, selected.ID())
	scoped, err = m.Promocode(ctx, owner, brand.ID(), scopedID)
	pvmCheck(t, err)
	if len(scoped.Campaign.Terms.ProductIDs) != 0 || scoped.Campaign.TermsLockedAt == nil {
		t.Fatal("catalog deletion did not preserve the historical lock", scoped)
	}
	if _, err = db.Exec(`DELETE FROM promocode_audit WHERE promocode_id=$1`, scopedID); err == nil {
		t.Fatal("database allowed audit rewriting")
	}
}

func TestPostgresPromocodeActorBudgetAndConcurrentReplay(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	ctx := t.Context()
	owner := managedUser(t, usecase.NewUsers(postgresql.NewUsers(db)), "promo_actor_owner")
	m := usecase.NewManagement(postgresql.NewManagement(db))
	var brands []int64
	for i := range 3 {
		brand, err := m.CreateBrand(ctx, owner, fmt.Sprintf("Actor Brand %d", i), fmt.Sprintf("promo-actor-%d", i))
		pvmCheck(t, err)
		brands = append(brands, brand.ID())
	}
	var wg sync.WaitGroup
	start := make(chan struct{})
	ids := make([]int64, 6)
	errs := make([]error, 6)
	for i := range ids {
		wg.Go(func() {
			<-start
			view, err := m.CreatePromocode(ctx, owner, brands[0], "test-concurrent-replay", pgPromoInput("ACTOR-REPLAY"))
			ids[i], errs[i] = view.Campaign.ID, err
		})
	}
	close(start)
	wg.Wait()
	for i, id := range ids {
		if errs[i] != nil || id <= 0 || id != ids[0] {
			t.Fatalf("replay %d: id=%d err=%v", i, id, errs[i])
		}
	}
	for i := range 24 {
		_, err := m.CreatePromocode(ctx, owner, brands[i%len(brands)], fmt.Sprintf("test-actor-submit-%d", i), pgPromoInput(fmt.Sprintf("ACTOR-%d", i)))
		pvmCheck(t, err)
	}
	var rate *usecase.PromoCreateRate
	_, err := m.CreatePromocode(ctx, owner, brands[2], "test-actor-denied", pgPromoInput("ACTOR-DENIED"))
	if !errors.As(err, &rate) || rate.RetryAfter < 1 || rate.RetryAfter > 600 {
		t.Fatal("cross-brand owner budget was not applied", err)
	}
	var spent int
	pvmCheck(t, db.Get(&spent, `SELECT attempts FROM promocode_create_budgets WHERE scope='brand' AND subject_id=$1`, brands[2]))
	if spent != 8 || count(t, db, "promocodes") != 25 || count(t, db, "promocode_audit") != 25 {
		t.Fatal("replay or actor rejection charged the wrong amount", spent)
	}
}
