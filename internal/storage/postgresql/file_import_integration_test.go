package postgresql_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"srez/internal/config"
	"srez/internal/fileimport"
	"srez/internal/handler"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func fileRequest(h *handler.Handler, method, path, token, options string, body []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+token)
	if options != "" {
		r.Header.Set("Content-Type", "application/octet-stream")
		r.Header.Set("X-Import-Options", options)
	} else if len(body) > 0 {
		r.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func decodeFileTest[T any](t *testing.T, response *httptest.ResponseRecorder, status int) T {
	t.Helper()
	var out T
	if response.Code != status || json.Unmarshal(response.Body.Bytes(), &out) != nil {
		t.Fatalf("status %d, want %d: %s", response.Code, status, response.Body.String())
	}
	return out
}

func fileTestSource(t *testing.T, data string, group string) usecase.ImportSource {
	t.Helper()
	doc, err := fileimport.Read(t.Context(), []byte(data), "csv", fileimport.Options{})
	if err != nil {
		t.Fatal(err)
	}
	source, err := fileimport.NewSource(t.Context(), doc, "csv", "exact-file", fileimport.Options{
		Header: 1, Grouping: group, Mapping: doc.Structure(1).Suggestions,
	})
	if err != nil {
		t.Fatal(err)
	}
	return source
}

func TestPostgresFileImportWithoutCRM(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	h := handler.NewWithUsers(nil)
	store := postgresql.NewCRMImports(f.db)
	h.SetFileImports(store)
	if err := h.EnableAuth(f.auth, f.tokens, config.Auth{}); err != nil {
		t.Fatal(err)
	}
	root := fmt.Sprintf("/workspace/brands/%d/file-imports", f.brands[0])
	foreign := fmt.Sprintf("/workspace/brands/%d/file-imports", f.brands[1])
	token := f.access[0]
	options := `{"header":1,"grouping":"id","mapping":{"id":0,"name":1,"price":2,"currency":3,"sku":4,"color":5,"size":6}}`
	data := []byte("ID;Name;Price;Currency;SKU;Color;Size\nT001;Футболка;3990;RUB;001;Белый;S\nT001;Футболка;3991;RUB;002;Белый;M\nT002;Пальто;3000;RUB;;;")
	if w := fileRequest(h, "GET", strings.Replace(root, "file-imports", "crm/connections", 1), token, "", nil); w.Code != 404 {
		t.Fatalf("CRM route: %d", w.Code)
	}
	if w := fileRequest(h, "POST", foreign+"/structure/csv", token, options, data); w.Code != 404 {
		t.Fatalf("foreign upload: %d", w.Code)
	}
	management := usecase.NewManagement(postgresql.NewManagement(f.db))
	if _, err := management.Invite(f.ctx, f.owners[0], f.brands[0], "crm_bravo", "editor", "support"); err != nil {
		t.Fatal(err)
	}
	if _, err := management.Invitation(f.ctx, f.owners[1], f.brands[0], true); err != nil {
		t.Fatal(err)
	}
	if w := fileRequest(h, "POST", root+"/structure/csv", f.access[1], options, data); w.Code != 403 {
		t.Fatalf("editor upload: %d", w.Code)
	}
	plan := decodeFileTest[usecase.FileImportPreview](t, fileRequest(h, "POST", root+"/previews/csv", token, options, data), 201)
	if plan.Products != 2 || plan.Variants != 2 || len(plan.Batches) != 1 {
		t.Fatalf("preview %+v", plan)
	}
	path := fmt.Sprintf("%s/sessions/%d", root, plan.Batches[0])
	foreignPath := fmt.Sprintf("%s/sessions/%d", foreign, plan.Batches[0])
	if w := fileRequest(h, "GET", foreignPath, f.access[1], "", nil); w.Code != 404 {
		t.Fatalf("foreign session %d", w.Code)
	}
	session := decodeFileTest[usecase.ImportSession](t, fileRequest(h, "GET", path, token, "", nil), 200)
	if !session.Preview.Items[0].NeedsPrice || len(session.Preview.Items[0].Product.FileKeys) != 0 {
		t.Fatalf("session %+v", session.Preview)
	}
	request := []byte(fmt.Sprintf(`{"revision":%q,"items":[{"item":0,"price":"399050"}]}`, session.Revision))
	selected := decodeFileTest[usecase.ImportSession](t, fileRequest(h, "PUT", path+"/selection", token, "", request), 200)
	old := []byte(fmt.Sprintf(`{"revision":%q}`, session.Revision))
	if w := fileRequest(h, "POST", path+"/confirm", token, "", old); w.Code != 409 {
		t.Fatalf("stale confirmation %d", w.Code)
	}
	confirmation := []byte(fmt.Sprintf(`{"revision":%q}`, selected.Revision))
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if w := fileRequest(h, "POST", path+"/confirm", token, "", confirmation); w.Code != 202 {
				t.Errorf("concurrent confirmation %d %s", w.Code, w.Body.String())
			}
		})
	}
	wg.Wait()
	for range 2 {
		wg.Go(func() {
			if _, err := postgresql.NewCRMImports(f.db).ProcessFile(f.ctx); err != nil {
				t.Errorf("worker: %v", err)
			}
		})
	}
	wg.Wait()
	job := decodeFileTest[usecase.ImportSession](t, fileRequest(h, "GET", path, token, "", nil), 200).Job
	if job.State != "completed" || job.Results[0].State != "created" || job.Results[1].State != "excluded" {
		t.Fatalf("results %+v", job)
	}
	if w := fileRequest(h, "GET", path+"/report", token, "", nil); w.Code != 200 || !strings.Contains(w.Body.String(), "Футболка") {
		t.Fatalf("report: %d %s", w.Code, w.Body.String())
	}
	reportURL := fmt.Sprintf("%s/report?batches=%d", root, plan.Batches[0])
	if w := fileRequest(h, "GET", reportURL, token, "", nil); w.Code != 200 || !strings.Contains(w.Body.String(), "Пальто;excluded") {
		t.Fatalf("combined report: %d %s", w.Code, w.Body.String())
	}
	if w := fileRequest(h, "GET", strings.Replace(reportURL, root, foreign, 1), f.access[1], "", nil); w.Code != 404 {
		t.Fatalf("foreign report: %d", w.Code)
	}
	var products int
	if err := f.db.Get(&products, `SELECT count(*) FROM products WHERE brand_id=$1 AND status='draft' AND price_kopecks=399050`, f.brands[0]); err != nil || products != 1 {
		t.Fatalf("products %d %v", products, err)
	}
	var variants int
	if err := f.db.Get(&variants, `SELECT count(*) FROM product_variants WHERE sku IN ('001','002') AND stock=0`); err != nil || variants != 2 {
		t.Fatalf("variants %d %v", variants, err)
	}
	var movements int
	if err := f.db.Get(&movements, `SELECT count(*) FROM inventory_movements`); err != nil || movements != 0 {
		t.Fatalf("inventory movements %d %v", movements, err)
	}
	replay := decodeFileTest[usecase.FileImportPreview](t, fileRequest(h, "POST", root+"/previews/csv", token, options, data), 201)
	if replay.Imported != 1 {
		t.Fatalf("replay %+v", replay)
	}
	template := fileRequest(h, "GET", root+"/templates/xlsx", token, "", nil)
	if template.Code != 200 {
		t.Fatalf("template %d", template.Code)
	}
	xlsx := decodeFileTest[usecase.FileImportPreview](t, fileRequest(h, "POST", root+"/previews/xlsx", token,
		`{"header":1,"grouping":"id","mapping":{"id":0,"name":1,"description":2,"category":3,"sku":4,"color":5,"size":6,"price":7,"currency":8}}`,
		template.Body.Bytes()), 201)
	if xlsx.Imported != 1 || xlsx.Products != 1 {
		t.Fatalf("explicit ID deduplication %+v", xlsx)
	}
	for range 17 {
		scope := usecase.ImportScope{Brand: f.brands[0], Actor: f.owners[0], File: true}
		if err := store.FileAccess(f.ctx, scope, true); err != nil {
			t.Fatal(err)
		}
	}
	if w := fileRequest(h, "POST", root+"/structure/csv", token, options, data); w.Code != 429 {
		t.Fatalf("upload quota: %d", w.Code)
	}
}

func TestPostgresFileImportRecoversPartialFailureAndRevocation(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	store := postgresql.NewCRMImports(f.db)
	scope := usecase.ImportScope{Brand: f.brands[0], Actor: f.owners[0], File: true}
	exec(t, f.db, `CREATE FUNCTION file_import_reject_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN IF NEW.name='Позиция с ошибкой' THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$`)
	exec(t, f.db, `CREATE TRIGGER file_import_reject_fixture BEFORE INSERT ON products
		FOR EACH ROW EXECUTE FUNCTION file_import_reject_fixture()`)
	queue := func(names string, count int) (usecase.ImportSession, usecase.ImportSession) {
		t.Helper()
		source := fileTestSource(t, "Name;Price;Currency\n"+names, "row")
		plan, err := store.FilePreview(f.ctx, scope, source)
		if err != nil {
			t.Fatal(err)
		}
		view, err := store.Session(f.ctx, scope, plan.Batches[0])
		if err != nil {
			t.Fatal(err)
		}
		choices := make([]usecase.ImportChoice, count)
		for index := range choices {
			choices[index].Item = index
		}
		selection, err := store.Select(f.ctx, scope, view.ID, view.Revision, choices)
		if err != nil {
			t.Fatal(err)
		}
		return selection, view
	}
	selected, _ := queue("Первая позиция;250;RUB\nПозиция с ошибкой;750;RUB\nТретья позиция;800;RUB", 3)
	if _, err := store.Confirm(f.ctx, scope, selected.ID, selected.Revision); err != nil {
		t.Fatal(err)
	}
	blocked, _ := queue("Четвёртая позиция;250;RUB", 1)
	if _, err := store.Confirm(f.ctx, scope, blocked.ID, blocked.Revision); !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("second import %v", err)
	}
	for range 5 {
		if processed, err := postgresql.NewCRMImports(f.db).ProcessFile(f.ctx); !processed || err != nil {
			t.Fatalf("worker step %v %v", processed, err)
		}
	}
	out, err := store.Session(f.ctx, scope, selected.ID)
	if err != nil || out.Job.State != "completed" || out.Job.Results[1].Code != "write_failed" ||
		out.Job.Results[0].State != "created" || out.Job.Results[2].State != "created" {
		t.Fatalf("partial output %+v %v", out.Job, err)
	}
	if _, err := store.Confirm(f.ctx, scope, blocked.ID, blocked.Revision); err != nil {
		t.Fatal(err)
	}
	exec(t, f.db, `DELETE FROM brand_memberships WHERE brand_id=$1 AND user_id=$2`, scope.Brand, scope.Actor)
	if processed, err := store.ProcessFile(f.ctx); !processed || err != nil {
		t.Fatalf("worker after revocation %v %v", processed, err)
	}
	var state, code string
	if err := f.db.QueryRow(`SELECT s.state,r.code FROM product_import_sessions s JOIN product_import_results r
		ON (s.brand_id,s.id)=(r.brand_id,r.session_id) WHERE s.brand_id=$1 AND s.id=$2`, scope.Brand, blocked.ID).Scan(&state, &code); err != nil || state != "cancelled" || code != "access_changed" {
		t.Fatalf("revocation state %s code %s: %v", state, code, err)
	}
}
