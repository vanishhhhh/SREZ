package postgresql_test

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/lib/pq"

	"srez/internal/config"
	"srez/internal/entities"
	"srez/internal/handler"
	"srez/internal/integration"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func seedImportSnapshot(t *testing.T, f crmFixture, index int, c usecase.CRMConnection, key string, failure bool, adjust ...func(*integration.Snapshot)) usecase.ImportScope {
	t.Helper()
	ctx := f.ctx
	queue := postgresql.NewCRMQueue(f.db)
	_, err := queue.Enqueue(ctx, f.owners[index], c.BrandID, c.ID, key, sha256.Sum256([]byte(key)))
	if err != nil {
		t.Fatal(err)
	}
	job, found, err := queue.ClaimForBrands(ctx, "import-test-fixture", []int64{c.BrandID})
	if err != nil || !found {
		t.Fatalf("claim CRM snapshot fixture: %v, %v", found, err)
	}
	snapshot := snapshotFixture(integration.ConnectionConfig{ExpectedAccount: c.Account, Stores: c.Settings.Stores, PriceType: c.Settings.PriceType, CurrencyID: c.Settings.CurrencyID})
	root := snapshot.Products[0].Rows[0]
	first := snapshot.Offers[0].Rows[0]
	first.SKU = "BLUE-M"
	second := first
	second.ID, second.Color, second.Size, second.SKU = "crm-variant-2", "Синий", "L", "BLUE-L"
	second.Attributes = nil
	second.Price.Money = &integration.Money{MinorUnits: 689900, Currency: integration.RUB}
	if failure {
		second.SKU = "ROLLBACK-FIXTURE"
	}
	simple := root
	simple.ID, simple.Name, simple.SKU = "simple", "Обычный товар", "SIMPLE"
	archived := simple
	archived.ID, archived.Name, archived.Archived = "archived", "Архивный товар", true
	toOffer := func(p integration.Product) integration.Offer {
		return integration.Offer{ID: p.ID, ParentID: p.ID, Kind: integration.Standalone, Name: p.Name,
			SKU: p.SKU, Price: p.Price, Archived: p.Archived, UpdatedAt: p.UpdatedAt, ObservedAt: p.ObservedAt}
	}
	snapshot.Products[0].Rows = []integration.Product{root, simple, archived}
	snapshot.Offers[0].Rows = []integration.Offer{first, second, toOffer(simple), toOffer(archived)}
	snapshot.Products[0].Pagination = integration.Pagination{Limit: 10, Total: 3}
	snapshot.Offers[0].Pagination = integration.Pagination{Limit: 10, Total: 4}
	for _, offer := range snapshot.Offers[0].Rows[1:] {
		snapshot.Stock[0].Rows = append(snapshot.Stock[0].Rows, integration.StockObservation{
			OfferID: offer.ID, OfferKind: offer.Kind, StoreID: c.Settings.Stores[0], Kind: integration.FreeStock,
			State: integration.StockMissing, ObservedAt: offer.ObservedAt,
		})
	}
	snapshot.Stock[0].Pagination = integration.Pagination{Limit: 10, Total: 4}
	for _, change := range adjust {
		change(&snapshot)
	}
	if err = queue.SaveSnapshot(ctx, job, snapshot); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := f.db.Get(&id, `SELECT id FROM crm_snapshots WHERE brand_id=$1 AND job_id=$2`, c.BrandID, job.ID); err != nil {
		t.Fatal(err)
	}
	return usecase.ImportScope{Brand: c.BrandID, Connection: c.ID, Snapshot: id, Actor: f.owners[index]}
}

func newImportFixture(t *testing.T, failure bool) (crmFixture, *postgresql.CRMImports, usecase.ImportScope) {
	t.Helper()
	f := newCRMFixture(t, crmProvider{})
	exec(t, f.db, `UPDATE brands SET status='active',description='Local CRM fixture',logo_url='https://example.test/fixture.png' WHERE id IN ($1,$2)`, f.brands[0], f.brands[1])
	store := postgresql.NewCRMImports(f.db)
	f.crm.ConfigureImport(store)
	f.crm.ConfigureSync(postgresql.NewCRMQueue(f.db), true)
	return f, store, seedImportSnapshot(t, f, 0, f.create(t, 0), "product-import-test", failure)
}

func pickImport(t *testing.T, f crmFixture, scope usecase.ImportScope, choices ...usecase.ImportChoice) usecase.ImportSession {
	t.Helper()
	session, err := f.crm.ImportPreview(f.ctx, scope, "")
	if err != nil {
		t.Fatal(err)
	}
	selected, err := f.crm.SelectImport(f.ctx, scope, session.ID, session.Revision, choices)
	if err != nil {
		t.Fatal(err)
	}
	return selected
}

func enqueueImport(t *testing.T, f crmFixture, scope usecase.ImportScope, session usecase.ImportSession) {
	t.Helper()
	job, err := f.crm.ConfirmImport(f.ctx, scope, session.ID, session.Revision)
	if err != nil || job.Job == nil || job.ID != session.ID {
		t.Fatalf("confirm import: %+v %v", job.Job, err)
	}
}

func workImport(t *testing.T, f crmFixture, store *postgresql.CRMImports, scope usecase.ImportScope, steps int) {
	t.Helper()
	for range steps {
		did, err := store.Process(f.ctx, []int64{scope.Brand})
		if err != nil || !did {
			t.Fatalf("process import: %v %v", did, err)
		}
	}
}

func TestPostgresProductImportFlow(t *testing.T) {
	f, store, scope := newImportFixture(t, false)
	before := map[string]int{}
	for _, table := range []string{"orders", "order_reservations", "inventory_balances", "inventory_movements",
		"inventory_obligations", "product_color_images", "payment_attempts"} {
		before[table] = count(t, f.db, table)
	}
	preview, err := f.crm.ImportPreview(f.ctx, scope, "")
	if err != nil {
		t.Fatal(err)
	}
	items := preview.Preview.Items
	if len(items) != 3 || items[0].State != "error" || !items[1].NeedsPrice || items[2].NeedsPrice ||
		len(items[1].Product.Variants) != 2 || count(t, f.db, "products") != 0 {
		t.Fatalf("invalid preview or changed catalog: %+v", items)
	}
	for _, choices := range [][]usecase.ImportChoice{
		{{Item: 0}}, {{Item: 1}}, {{Item: 2}, {Item: 2}}, {{Item: 99}},
	} {
		if _, err := f.crm.SelectImport(f.ctx, scope, preview.ID, preview.Revision, choices); !errors.Is(err, entities.ErrInvalidValue) {
			t.Fatalf("accepted invalid selection: %v, %v", choices, err)
		}
	}
	price := int64(659900)
	choices := []usecase.ImportChoice{{Item: 1, Price: &price, Category: entities.CategoryTShirt}, {Item: 2}}
	selected, err := f.crm.SelectImport(f.ctx, scope, preview.ID, preview.Revision, choices)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.crm.SelectImport(f.ctx, scope, preview.ID, preview.Revision, choices[:1]); !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("stale edit replaced the current selection: %v", err)
	}
	if retry, err := f.crm.SelectImport(f.ctx, scope, preview.ID, preview.Revision, choices); err != nil || retry.Revision != selected.Revision {
		t.Fatalf("retry of the same selection was not idempotent: %v", err)
	}
	if _, err = f.crm.ConfirmImport(f.ctx, scope, preview.ID, preview.Revision); !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("accepted stale selection: %v", err)
	}
	other := pickImport(t, f, scope, choices[0])
	calls := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := f.crm.ConfirmImport(f.ctx, scope, selected.ID, selected.Revision)
			calls <- err
		}()
	}
	for range 2 {
		if err := <-calls; err != nil {
			t.Fatalf("concurrent retry failed: %v", err)
		}
	}
	if _, err = f.crm.ConfirmImport(f.ctx, scope, other.ID, other.Revision); !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("second active job did not conflict: %v", err)
	}
	for range 2 {
		go func() {
			_, err := store.Process(f.ctx, []int64{scope.Brand})
			calls <- err
		}()
	}
	for range 2 {
		if err := <-calls; err != nil {
			t.Fatalf("concurrent workers failed: %v", err)
		}
	}
	replay, err := f.crm.ConfirmImport(f.ctx, scope, selected.ID, selected.Revision)
	if err != nil || replay.Job.State != "completed" || replay.Job.Done != 2 ||
		replay.Job.Results[0].State != "created" || replay.Job.Results[1].State != "created" {
		t.Fatalf("incorrect replay: %+v %v", replay.Job, err)
	}
	enqueueImport(t, f, scope, other)
	workImport(t, f, store, scope, 1)
	repeated, err := f.crm.ImportSession(f.ctx, scope, other.ID)
	if err != nil || repeated.Job.Results[0].State != "imported" {
		t.Fatalf("stale plan duplicated a product: %+v %v", repeated.Job, err)
	}
	var stock, priceSaved int64
	var drafts int
	if err = f.db.Get(&stock, `SELECT sum(stock) FROM product_variants`); err != nil || stock != 0 {
		t.Fatalf("external inventory imported: %d %v", stock, err)
	}
	if err = f.db.Get(&priceSaved, `SELECT price_kopecks FROM products WHERE name='Льняная рубашка' AND category='tshirt'`); err != nil || priceSaved != price {
		t.Fatalf("explicit resolution not applied: %d %v", priceSaved, err)
	}
	if err = f.db.Get(&drafts, `SELECT count(*) FROM products WHERE status='draft'`); err != nil || drafts != 2 ||
		count(t, f.db, "products") != 2 || count(t, f.db, "product_colors") != 2 || count(t, f.db, "crm_external_ids") != 4 {
		t.Fatalf("unexpected catalog after import: drafts=%d %v", drafts, err)
	}
	for table, n := range before {
		if count(t, f.db, table) != n {
			t.Errorf("import modified %s", table)
		}
	}
	if _, err := f.crm.Disconnect(f.ctx, scope.Actor, scope.Brand, scope.Connection, true); err != nil {
		t.Fatal(err)
	}
	f.reopenVerification(t, 0)
	reconnected := seedImportSnapshot(t, f, 0, f.create(t, 0), "same-account", false)
	reconnectedPreview, err := f.crm.ImportPreview(f.ctx, reconnected, "")
	if err != nil || reconnectedPreview.Preview.Items[1].State != "imported" || reconnectedPreview.Preview.Items[2].State != "imported" {
		t.Fatalf("same account mappings lost after reconnection: %v", err)
	}
}

func TestPostgresProductImportPartialRollback(t *testing.T) {
	f, store, scope := newImportFixture(t, true)
	exec(t, f.db, `CREATE FUNCTION refuse_import_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.sku='ROLLBACK-FIXTURE' THEN RAISE EXCEPTION 'fixture variant persistence failure'; END IF;
            RETURN NEW;
        END $$;
        CREATE TRIGGER refuse_import_fixture BEFORE INSERT ON product_variants
        FOR EACH ROW EXECUTE FUNCTION refuse_import_fixture()`)
	price := int64(679000)
	selected := pickImport(t, f, scope, usecase.ImportChoice{Item: 1, Price: &price}, usecase.ImportChoice{Item: 2})
	enqueueImport(t, f, scope, selected)
	workImport(t, f, store, scope, 1)
	for _, table := range []string{"products", "product_colors", "product_variants", "crm_external_ids"} {
		if count(t, f.db, table) != 0 {
			t.Errorf("partial transaction left rows in %s", table)
		}
	}
	workImport(t, f, store, scope, 3)
	result, err := f.crm.ImportSession(f.ctx, scope, selected.ID)
	if err != nil || result.Job.State != "completed" || result.Job.Results[0].Code != "write_failed" ||
		result.Job.Results[1].State != "created" || count(t, f.db, "products") != 1 || count(t, f.db, "crm_external_ids") != 1 {
		t.Fatalf("unexpected partial result: %+v %v", result.Job, err)
	}
}

func TestPostgresProductImportAccess(t *testing.T) {
	t.Run("scope and strict request", func(t *testing.T) {
		f, _, scope := newImportFixture(t, false)
		foreign := seedImportSnapshot(t, f, 1, f.create(t, 1), "foreign-import-test", false)
		h := handler.NewWithUsers(nil)
		h.SetCRM(f.crm)
		if err := h.EnableAuth(f.auth, f.tokens, config.Auth{}); err != nil {
			t.Fatal(err)
		}
		selected := pickImport(t, f, scope, usecase.ImportChoice{Item: 2})
		base := fmt.Sprintf("/workspace/brands/%d/crm/connections/%d/snapshots/%d/imports", scope.Brand, scope.Connection, scope.Snapshot)
		foreignBase := fmt.Sprintf("/workspace/brands/%d/crm/connections/%d/snapshots/%d/imports", scope.Brand, scope.Connection, foreign.Snapshot)
		check := func(method, path, body string, actor, status int) {
			t.Helper()
			req := httptest.NewRequest(method, path, strings.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+f.access[actor])
			response := httptest.NewRecorder()
			h.ServeHTTP(response, req)
			if response.Code != status || strings.Contains(response.Body.String(), crmToken) || response.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("%s got %d expected %d: %s", method, response.Code, status, response.Body.String())
			}
		}
		check(http.MethodPost, foreignBase, "{}", 0, 404)
		check(http.MethodGet, fmt.Sprintf("%s/%d", base, selected.ID), "", 1, 404)
		check(http.MethodPut, fmt.Sprintf("%s/%d/selection", base, selected.ID), `{"items":[{"item":2,"name":"forged"}]}`, 0, 400)
		check(http.MethodPut, fmt.Sprintf("%s/%d/selection", base, selected.ID), `{"items":[{}]}`, 0, 400)
		check(http.MethodPost, fmt.Sprintf("%s/%d/confirm", base, selected.ID), `{"revision":"`+strings.Repeat("a", 64)+`"}`, 0, 409)
		if count(t, f.db, "products") != 0 {
			t.Fatal("invalid import changed the catalog")
		}
		for _, invalidConnection := range []int64{foreign.Connection, foreign.Connection + 1} {
			_, err := f.db.Exec(`INSERT INTO crm_external_ids (brand_id,connection_id,kind,external_id,product_id)
                VALUES ($1,$2,'product','legacy-scope-test',-1)`, scope.Brand, invalidConnection)
			var constraint *pq.Error
			if !errors.As(err, &constraint) || constraint.Code != "23503" ||
				constraint.Message != "CRM mapping connection does not exist in this brand" {
				t.Fatalf("legacy INSERT did not reject invalid connection scope: %v", err)
			}
		}
	})
	for _, change := range []string{"revoked", "membership", "config_generation", "credential_generation"} {
		t.Run(change, func(t *testing.T) {
			f, store, scope := newImportFixture(t, false)
			session := pickImport(t, f, scope, usecase.ImportChoice{Item: 2})
			enqueueImport(t, f, scope, session)
			switch change {
			case "revoked":
				if _, err := f.crm.Disconnect(f.ctx, scope.Actor, scope.Brand, scope.Connection, true); err != nil {
					t.Fatal(err)
				}
			case "membership":
				exec(t, f.db, `DELETE FROM brand_memberships WHERE brand_id=$1 AND user_id=$2`, scope.Brand, scope.Actor)
			case "config_generation":
				exec(t, f.db, `UPDATE crm_connections SET config_generation=config_generation+1 WHERE brand_id=$1 AND id=$2`, scope.Brand, scope.Connection)
			case "credential_generation":
				f.reopenVerification(t, 0)
				if _, err := f.crm.ReplaceCredentials(f.ctx, scope.Actor, scope.Brand, scope.Connection, integration.BearerToken(crmToken+"-replacement")); err != nil {
					t.Fatal(err)
				}
			}
			workImport(t, f, store, scope, 1)
			var state string
			if err := f.db.Get(&state, `SELECT state FROM product_import_sessions WHERE id=$1`, session.ID); err != nil ||
				state != "cancelled" || count(t, f.db, "products") != 0 {
				t.Fatalf("stale import wrote a product: state=%s, %v", state, err)
			}
		})
	}
}

func TestPostgresProductImportVariantLimitWithArchivedOffers(t *testing.T) {
	f, _, scope := newImportFixture(t, false)
	conn, err := f.crm.Get(f.ctx, scope.Actor, scope.Brand, scope.Connection)
	if err != nil {
		t.Fatal(err)
	}
	for _, active := range []int{usecase.ImportVariantLimit, usecase.ImportVariantLimit + 1} {
		key := fmt.Sprintf("variants-%d", active)
		snapshot := seedImportSnapshot(t, f, 0, conn, key, false, func(s *integration.Snapshot) {
			prototype := s.Offers[0].Rows[0]
			for i := 0; i < active-1; i++ {
				row := prototype
				row.ID = integration.ExternalID(fmt.Sprintf("test-offer-%02d", i))
				row.Size = fmt.Sprintf("Size-%02d", i)
				row.Attributes = nil
				row.Archived = i == 0
				if row.Archived {
					row.ID = "000-archived-offer"
				}
				s.Offers[0].Rows = append(s.Offers[0].Rows, row)
				s.Stock[0].Rows = append(s.Stock[0].Rows, integration.StockObservation{
					OfferID: row.ID, OfferKind: row.Kind, StoreID: conn.Settings.Stores[0], Kind: integration.FreeStock,
					State: integration.StockMissing, ObservedAt: row.ObservedAt,
				})
			}
			s.Offers[0].Pagination = integration.Pagination{Limit: 50, Total: len(s.Offers[0].Rows)}
			s.Stock[0].Pagination = integration.Pagination{Limit: 50, Total: len(s.Stock[0].Rows)}
		})
		preview, err := f.crm.ImportPreview(f.ctx, snapshot, "")
		if err != nil {
			t.Fatal(err)
		}
		item := preview.Preview.Items[1]
		overflow := active > usecase.ImportVariantLimit
		if item.Product.OverLimit != overflow || (item.State == "error") != overflow ||
			len(item.Product.Variants) != usecase.ImportVariantLimit {
			t.Fatalf("wrong limit classification for %d active variants: %+v", active, item)
		}
		if !overflow && (!item.Product.ArchivedVariants || item.Product.Variants[0].Archived) {
			t.Fatal("archived offer displaced an active variant or was not reported")
		}
	}
}
