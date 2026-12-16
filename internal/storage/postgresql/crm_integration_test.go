package postgresql_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"srez/internal/config"
	"srez/internal/handler"
	"srez/internal/integration"
	"srez/internal/security"
	"srez/internal/storage/postgresql"
	"srez/internal/testsupport"
	"srez/internal/usecase"
)

const crmAccountA = "00000000-0000-0000-0000-000000000001"
const crmAccountB = "00000000-0000-0000-0000-000000000002"
const crmToken = "synthetic-crm-marker-integration"

var crmTestSettings = usecase.CRMSettings{
	Stores:     []integration.ExternalID{"00000000-0000-0000-0000-000000000011"},
	PriceType:  "00000000-0000-0000-0000-000000000021",
	CurrencyID: "00000000-0000-0000-0000-000000000031", Currency: integration.RUB,
}

type crmProvider struct {
	check func(context.Context, integration.ConnectionConfig, integration.Credentials) (integration.ConnectionIdentity, error)
}

func (crmProvider) Provider() integration.ProviderID { return "moysklad" }
func (p crmProvider) CheckConnection(ctx context.Context, cfg integration.ConnectionConfig, credentials integration.Credentials) (integration.ConnectionIdentity, error) {
	if p.check != nil {
		return p.check(ctx, cfg, credentials)
	}
	switch credentials.BearerToken() {
	case crmToken, crmToken + "-replacement":
		return integration.ConnectionIdentity{Provider: p.Provider(), Account: crmAccountA, Stores: cfg.Stores}, nil
	case crmToken + "-other-account":
		return integration.ConnectionIdentity{Provider: p.Provider(), Account: crmAccountB, Stores: cfg.Stores}, nil
	default:
		return integration.ConnectionIdentity{}, &integration.Error{Code: integration.InvalidCredentials}
	}
}

func (crmProvider) ReadCatalog(context.Context, integration.ConnectionConfig, integration.Credentials) (integration.Snapshot, error) {
	panic("connection management must not read the catalog")
}

type crmFixture struct {
	ctx    context.Context
	db     *sqlx.DB
	crm    *usecase.CRM
	auth   *usecase.Auth
	tokens *security.Tokens
	brands [2]int64
	owners [2]int64
	access [2]string
}

func newCRMFixture(t *testing.T, providers ...integration.Provider) crmFixture {
	t.Helper()
	db := testDB(t)
	migrate(t, db)
	return crmFixtureWithDB(t, db, providers...)
}

func crmFixtureWithDB(t *testing.T, db *sqlx.DB, providers ...integration.Provider) crmFixture {
	t.Helper()
	ctx := context.Background()
	registry, err := integration.NewRegistry(providers...)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := integration.ParseCredentialKeys("current", "current:"+base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32)))
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := security.NewTokens(security.Digest("crm-test-jwt"), security.Digest("crm-test-csrf"), "srez", "api")
	if err != nil {
		t.Fatal(err)
	}
	auth, verification, inbox := testsupport.NewAuth(db, security.NewPasswords(2), tokens)
	management := usecase.NewManagement(postgresql.NewManagement(db))
	f := crmFixture{ctx: ctx, db: db, auth: auth, tokens: tokens}
	for i, name := range []string{"crm_alpha", "crm_bravo"} {
		email := name + "@example.test"
		password := "synthetic CRM auth password 123"
		user, err := auth.Register(ctx, email, name, name, password, true, usecase.CurrentAgreementVersion)
		if err != nil {
			t.Fatal(err)
		}
		if err = inbox.Verify(ctx, verification, email); err != nil {
			t.Fatal(err)
		}
		session, err := auth.Login(ctx, email, password)
		if err != nil {
			t.Fatal(err)
		}
		brand, err := management.CreateBrand(ctx, user.ID(), "CRM test brand", strings.ReplaceAll(name, "_", "-"))
		if err != nil {
			t.Fatal(err)
		}
		f.brands[i], f.owners[i], f.access[i] = brand.ID(), user.ID(), session.AccessToken
	}
	f.crm = usecase.NewCRM(postgresql.NewCRM(db), registry, keys, f.brands[:])
	return f
}

func (f crmFixture) create(t *testing.T, index int) usecase.CRMConnection {
	t.Helper()
	c, err := f.crm.Create(f.ctx, f.owners[index], f.brands[index], "moysklad", crmTestSettings, integration.BearerToken(crmToken))
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func (f crmFixture) reopenVerification(t *testing.T, index int) {
	t.Helper()
	exec(t, f.db, `UPDATE crm_verification_limits SET available_at=clock_timestamp() WHERE brand_id=$1`, f.brands[index])
}

func TestPostgresCRMConnectionLifecycle(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	c := f.create(t, 0)
	if c.Account != crmAccountA || c.State != usecase.CRMActive {
		t.Fatalf("provider identity or state not stored: %+v", c)
	}
	if _, err := f.crm.Check(f.ctx, f.owners[0], f.brands[0], c.ID); !errors.Is(err, usecase.ErrCRMRateLimited) {
		t.Fatalf("verification quota: %v", err)
	}
	f.reopenVerification(t, 0)
	_, err := f.crm.ReplaceCredentials(f.ctx, f.owners[0], f.brands[0], c.ID, integration.BearerToken(crmToken+"-other-account"))
	var provider *integration.Error
	if !errors.As(err, &provider) || provider.Code != integration.AccountMismatch {
		t.Fatalf("provider account change accepted: %v", err)
	}
	f.reopenVerification(t, 0)
	_, err = f.crm.ReplaceCredentials(f.ctx, f.owners[0], f.brands[0], c.ID, integration.BearerToken(crmToken+"-invalid"))
	if !errors.As(err, &provider) || provider.Code != integration.InvalidCredentials {
		t.Fatalf("invalid credential accepted: %v", err)
	}
	f.reopenVerification(t, 0)
	jobQueue := postgresql.NewCRMQueue(f.db)
	job, err := jobQueue.Enqueue(f.ctx, f.owners[0], f.brands[0], c.ID, "before-rotation", sha256.Sum256([]byte("preview")))
	if err != nil {
		t.Fatal(err)
	}
	rotated, err := f.crm.ReplaceCredentials(f.ctx, f.owners[0], f.brands[0], c.ID, integration.BearerToken(crmToken+"-replacement"))
	if err != nil || rotated.CredentialGeneration != c.CredentialGeneration+1 {
		t.Fatalf("credential replacement: %+v %v", rotated, err)
	}
	job, err = jobQueue.Get(f.ctx, f.owners[0], f.brands[0], c.ID, job.ID)
	if err != nil || job.State != "cancelled" {
		t.Fatalf("old generation job remained runnable: %+v %v", job, err)
	}
	var cipher []byte
	if err := f.db.Get(&cipher, `SELECT ciphertext FROM crm_credentials WHERE brand_id=$1 AND connection_id=$2`, c.BrandID, c.ID); err != nil || bytes.Contains(cipher, []byte(crmToken)) {
		t.Fatal("encrypted token missing or plaintext stored")
	}
	f.reopenVerification(t, 0)
	verified, err := f.crm.Check(f.ctx, f.owners[0], f.brands[0], c.ID)
	if err != nil || verified.Diagnostic != "ok" {
		t.Fatalf("check with replaced credential: %+v %v", verified, err)
	}
	revoke, err := f.crm.Disconnect(f.ctx, f.owners[0], f.brands[0], c.ID, true)
	if err != nil || revoke.State != usecase.CRMRevoked || count(t, f.db, "crm_credentials") != 0 ||
		count(t, f.db, "crm_jobs") != 1 || count(t, f.db, "crm_audit_events") != 6 {
		t.Fatalf("revocation did not erase credential and retain history: %+v %v", revoke, err)
	}
}

func TestPostgresCRMHTTPIsolation(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	b := f.create(t, 1)
	h := handler.NewWithUsers(nil)
	h.SetCRM(f.crm)
	if err := h.EnableAuth(f.auth, f.tokens, config.Auth{}); err != nil {
		t.Fatal(err)
	}
	call := func(method, path, body, access string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if access != "" {
			req.Header.Set("Authorization", "Bearer "+access)
		}
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != want || strings.Contains(res.Body.String(), crmToken) || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s got status=%d want=%d or invalid data/cache controls", method, path, res.Code, want)
		}
		return res
	}
	pathA := fmt.Sprintf("/workspace/brands/%d/crm/connections", f.brands[0])
	pathB := fmt.Sprintf("/workspace/brands/%d/crm/connections", f.brands[1])
	settings, err := json.Marshal(crmTestSettings)
	if err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"provider":"moysklad","token":%q,"settings":%s}`, crmToken, settings)
	call("POST", pathA, body, "", 401)
	call("POST", pathA, strings.TrimSuffix(body, "}")+`,"external_account_id":"spoof"}`, f.access[0], 400)
	created := call("POST", pathA, body, f.access[0], 201)
	var a usecase.CRMConnection
	if err = json.Unmarshal(created.Body.Bytes(), &a); err != nil || a.Account != crmAccountA {
		t.Fatal("provider-verified account missing")
	}
	call("GET", pathA, "", f.access[0], 200)
	call("GET", fmt.Sprintf("%s/%d", pathA, a.ID), "", f.access[0], 200)
	foreignID := fmt.Sprintf("%s/%d", pathA, b.ID)
	foreignBrand := fmt.Sprintf("%s/%d", pathB, b.ID)
	crossID := call("GET", foreignID, "", f.access[0], 404)
	cross := call("GET", foreignBrand, "", f.access[0], 404)
	missing := call("GET", pathA+"/999999", "", f.access[0], 404)
	if cross.Body.String() != missing.Body.String() || crossID.Body.String() != missing.Body.String() {
		t.Fatal("foreign and missing records differ")
	}
	call("PUT", foreignBrand+"/settings", string(settings), f.access[0], 404)
	call("DELETE", foreignID+"/credentials", "", f.access[0], 404)
	call("GET", foreignBrand, "", f.access[1], 200)
	call("PUT", fmt.Sprintf("%s/%d/settings", pathA, a.ID), string(settings), f.access[0], 429)
}

func TestPostgresCRMVerificationRechecksAuthority(t *testing.T) {
	entered := make(chan struct{})
	unblock := make(chan struct{})
	p := crmProvider{check: func(ctx context.Context, c integration.ConnectionConfig, secrets integration.Credentials) (integration.ConnectionIdentity, error) {
		if c.ExpectedAccount != "" {
			entered <- struct{}{}
			select {
			case <-unblock:
			case <-ctx.Done():
				return integration.ConnectionIdentity{}, ctx.Err()
			}
		}
		return (crmProvider{}).CheckConnection(ctx, c, secrets)
	}}
	f := newCRMFixture(t, p)
	c := f.create(t, 0)
	f.reopenVerification(t, 0)
	done := make(chan error, 1)
	go func() { _, err := f.crm.Check(f.ctx, f.owners[0], f.brands[0], c.ID); done <- err }()
	<-entered
	exec(t, f.db, `UPDATE brand_memberships SET role='staff' WHERE brand_id=$1 AND user_id=$2`, f.brands[0], f.owners[0])
	unblock <- struct{}{}
	if err := <-done; !errors.Is(err, usecase.ErrForbidden) {
		t.Fatalf("role change accepted: %v", err)
	}
	exec(t, f.db, `UPDATE brand_memberships SET role='owner' WHERE brand_id=$1 AND user_id=$2`, f.brands[0], f.owners[0])
	f.reopenVerification(t, 0)
	go func() { _, err := f.crm.Check(f.ctx, f.owners[0], f.brands[0], c.ID); done <- err }()
	<-entered
	if _, err := f.crm.Disconnect(f.ctx, f.owners[0], f.brands[0], c.ID, false); err != nil {
		t.Fatal(err)
	}
	unblock <- struct{}{}
	if err := <-done; !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("disabled connection accepted check: %v", err)
	}
	if count(t, f.db, "crm_audit_events") != 2 {
		t.Fatal("stale verification was audited as complete")
	}
}

func TestPostgresCRMQueueFencing(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	c := f.create(t, 0)
	q := postgresql.NewCRMQueue(f.db)
	hash := sha256.Sum256([]byte("preview"))
	job, err := q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "request-1", hash)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "request-1", hash)
	if err != nil || replay.ID != job.ID {
		t.Fatalf("idempotent replay: %+v %v", replay, err)
	}
	if _, err = q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "request-1", sha256.Sum256([]byte("changed"))); !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("changed request replay: %v", err)
	}
	if _, err = q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "request-2", hash); !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("second active job: %v", err)
	}
	claimed := make(chan postgresql.CRMJob, 8)
	var workers sync.WaitGroup
	for i := 0; i < 8; i++ {
		workers.Go(func() {
			lease, ok, err := q.Claim(f.ctx, fmt.Sprintf("worker-%d", i))
			if err != nil {
				t.Error(err)
			}
			if ok {
				claimed <- lease
			}
		})
	}
	workers.Wait()
	close(claimed)
	if len(claimed) != 1 {
		t.Fatalf("concurrent claims=%d", len(claimed))
	}
	first := <-claimed
	if _, err = q.Renew(f.ctx, first); err != nil {
		t.Fatal(err)
	}
	exec(t, f.db, `UPDATE crm_jobs SET lease_until=clock_timestamp() WHERE brand_id=$1 AND connection_id=$2 AND id=$3`, c.BrandID, c.ID, job.ID)
	if _, err = q.Complete(f.ctx, first, neverWriteCRMResult(t)); !errors.Is(err, postgresql.ErrCRMLeaseLost) {
		t.Fatalf("expired worker finished: %v", err)
	}
	if n, err := q.Recover(f.ctx); n != 1 || err != nil {
		t.Fatalf("expired lease recovery: %d %v", n, err)
	}
	recovered, err := q.Get(f.ctx, f.owners[0], c.BrandID, c.ID, job.ID)
	if err != nil || recovered.State != "retrying" || recovered.LeaseOwner != nil {
		t.Fatalf("invalid recovery: %+v %v", recovered, err)
	}
	exec(t, f.db, `UPDATE crm_jobs SET available_at=clock_timestamp() WHERE brand_id=$1 AND connection_id=$2 AND id=$3`, c.BrandID, c.ID, job.ID)
	second, ok, err := q.Claim(f.ctx, "worker-recovered")
	if err != nil || !ok || second.Fence <= first.Fence || second.Attempts != 2 {
		t.Fatalf("invalid reassignment: %+v %v", second, err)
	}
	if _, err = q.Renew(f.ctx, first); !errors.Is(err, postgresql.ErrCRMLeaseLost) {
		t.Fatalf("old worker renewed: %v", err)
	}
	retry, err := q.Retry(f.ctx, second, 3*time.Second)
	if err != nil || retry.State != "retrying" || !retry.AvailableAt.After(second.AvailableAt) {
		t.Fatalf("retry scheduling: %+v %v", retry, err)
	}
	exec(t, f.db, `UPDATE crm_jobs SET available_at=clock_timestamp(), max_attempts=3 WHERE brand_id=$1 AND connection_id=$2 AND id=$3`, c.BrandID, c.ID, job.ID)
	third, ok, err := q.Claim(f.ctx, "worker-final")
	if err != nil || !ok || third.Attempts != 3 {
		t.Fatalf("invalid final claim: %+v %v", third, err)
	}
	final, err := q.Retry(f.ctx, third, 0)
	if err != nil || final.State != "failed" {
		t.Fatalf("attempt limit failed: %+v %v", final, err)
	}
	next, err := q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "request-2", hash)
	if err != nil {
		t.Fatal(err)
	}
	revoked, ok, err := q.Claim(f.ctx, "worker-revoked")
	if err != nil || !ok || revoked.ID != next.ID {
		t.Fatalf("claim for revocation: %+v %v", revoked, err)
	}
	if _, err = f.crm.Disconnect(f.ctx, f.owners[0], c.BrandID, c.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err = q.Complete(f.ctx, revoked, neverWriteCRMResult(t)); !errors.Is(err, postgresql.ErrCRMLeaseLost) {
		t.Fatalf("revoked worker finished: %v", err)
	}
	final, err = q.Get(f.ctx, f.owners[0], c.BrandID, c.ID, next.ID)
	if err != nil || final.State != "cancelled" {
		t.Fatalf("revoked job: %+v %v", final, err)
	}
}

func TestPostgresCRMConstraintsAndRollback(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	a := f.create(t, 0)
	b := f.create(t, 1)
	_, err := f.db.Exec(`INSERT INTO crm_audit_events (brand_id,connection_id,actor_id,event)
        VALUES ($1,$2,$3,'checked')`, a.BrandID, b.ID, f.owners[0])
	var constraint *pq.Error
	if !errors.As(err, &constraint) || constraint.Code != "23503" {
		t.Fatalf("cross-brand foreign key: %v", err)
	}
	err = postgresql.NewCRM(f.db).WithinCRMBrand(f.ctx, a.BrandID, f.owners[0], func(tx usecase.CRMTx) error {
		if err := tx.AuditConnection(f.ctx, a.ID, "checked"); err != nil {
			return err
		}
		return usecase.ErrConflict
	})
	if !errors.Is(err, usecase.ErrConflict) || count(t, f.db, "crm_audit_events") != 2 {
		t.Fatalf("transaction rollback: %v", err)
	}
	assertCRMMappingScopes(t, f.db, a, b)
}

func assertCRMMappingScopes(t *testing.T, db *sqlx.DB, a, b usecase.CRMConnection) {
	t.Helper()
	catalog := func(brand int64) (product, color, variant int64) {
		t.Helper()
		if err := db.Get(&product, `INSERT INTO products (brand_id,name,price_kopecks,status,created_at,updated_at)
            VALUES ($1,'CRM fixture',0,'draft',now(),now()) RETURNING id`, brand); err != nil {
			t.Fatal(err)
		}
		if err := db.Get(&color, `INSERT INTO product_colors (product_id,color,color_key)
            VALUES ($1,'Black','black') RETURNING id`, product); err != nil {
			t.Fatal(err)
		}
		if err := db.Get(&variant, `INSERT INTO product_variants (product_color_id,size,size_key,stock)
            VALUES ($1,'M','m',0) RETURNING id`, color); err != nil {
			t.Fatal(err)
		}
		return
	}
	product, color, variant := catalog(a.BrandID)
	foreignProduct, foreignColor, foreignVariant := catalog(b.BrandID)
	const insertMap = `INSERT INTO crm_external_ids
        (brand_id,connection_id,kind,external_id,product_id,color_id,variant_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`
	exec(t, db, insertMap, a.BrandID, a.ID, "product", "same-provider-id", product, nil, nil)
	exec(t, db, insertMap, a.BrandID, a.ID, "variant", "same-provider-id", product, color, variant)
	for _, scope := range [][3]int64{
		{foreignProduct, foreignColor, foreignVariant},
		{product, foreignColor, foreignVariant},
		{product, color, foreignVariant},
	} {
		_, err := db.Exec(insertMap, a.BrandID, a.ID, "variant", "invalid-scope", scope[0], scope[1], scope[2])
		var constraint *pq.Error
		if !errors.As(err, &constraint) || constraint.Code != "23503" {
			t.Fatalf("mapping crossed the catalog ownership chain: %v", err)
		}
	}
	exec(t, db, `DELETE FROM product_variants WHERE id=$1`, variant)
	if count(t, db, "crm_external_ids") != 1 {
		t.Fatal("local variant deletion did not remove only its mapping")
	}
}

func neverWriteCRMResult(t *testing.T) func(context.Context, sqlx.ExtContext, postgresql.CRMJob) error {
	return func(context.Context, sqlx.ExtContext, postgresql.CRMJob) error {
		t.Error("stale worker invoked its result writer")
		return nil
	}
}

func TestPostgresCRMQueueCommitsSnapshotAtomically(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	c := f.create(t, 0)
	q := postgresql.NewCRMQueue(f.db)
	job, err := q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "snapshot", sha256.Sum256([]byte("preview")))
	if err != nil {
		t.Fatal(err)
	}
	lease, ok, err := q.Claim(f.ctx, "snapshot-worker")
	if err != nil || !ok {
		t.Fatalf("snapshot claim: %v", err)
	}
	insertSnapshot := func(ctx context.Context, tx sqlx.ExtContext, job postgresql.CRMJob) (int64, error) {
		var snapshot int64
		err := sqlx.GetContext(ctx, tx, &snapshot, `INSERT INTO crm_snapshots
            (brand_id,connection_id,job_id,config_generation,credential_generation,contract_version,
             adapter_version,store_ids,price_type_id,currency_id,started_at,finished_at)
            SELECT brand_id,connection_id,$3,$4,$5,1,'test',store_ids,price_type_id,currency_id,
                clock_timestamp(),clock_timestamp()
            FROM crm_provider_settings WHERE brand_id=$1 AND connection_id=$2 RETURNING id`,
			job.BrandID, job.ConnectionID, job.ID, job.ConfigGeneration, job.CredentialGeneration)
		return snapshot, err
	}
	_, err = q.Complete(f.ctx, lease, func(ctx context.Context, tx sqlx.ExtContext, job postgresql.CRMJob) error {
		if _, err := insertSnapshot(ctx, tx, job); err != nil {
			return err
		}
		return usecase.ErrConflict
	})
	if !errors.Is(err, usecase.ErrConflict) || count(t, f.db, "crm_snapshots") != 0 {
		t.Fatalf("snapshot rollback: %v", err)
	}
	running, err := q.Get(f.ctx, f.owners[0], c.BrandID, c.ID, job.ID)
	if err != nil || running.State != "running" {
		t.Fatalf("completion rollback: %+v %v", running, err)
	}
	var snapshotID int64
	complete, err := q.Complete(f.ctx, lease, func(ctx context.Context, tx sqlx.ExtContext, job postgresql.CRMJob) error {
		snapshotID, err = insertSnapshot(ctx, tx, job)
		return err
	})
	if err != nil || complete.State != "succeeded" || snapshotID == 0 || count(t, f.db, "crm_snapshots") != 1 {
		t.Fatalf("completion without committed snapshot: %+v %v", complete, err)
	}
	_, err = f.db.Exec(`INSERT INTO crm_observations (brand_id,connection_id,snapshot_id,kind,external_id,observed_at)
        VALUES ($1,$2,$3,'variant','external-variant',clock_timestamp())`, c.BrandID, c.ID, snapshotID)
	var constraint *pq.Error
	if !errors.As(err, &constraint) || constraint.Code != "23514" {
		t.Fatalf("observation without parent identity: %v", err)
	}
	_, err = f.db.Exec(`INSERT INTO crm_observations (brand_id,connection_id,snapshot_id,kind,external_id,observed_at)
        VALUES ($1,$2,$3,'product','external-product',clock_timestamp())`, f.brands[1], c.ID, snapshotID)
	if !errors.As(err, &constraint) || constraint.Code != "23503" {
		t.Fatalf("unscoped snapshot observation: %v", err)
	}
	exec(t, f.db, `INSERT INTO crm_observations (brand_id,connection_id,snapshot_id,kind,external_id,parent_external_id,observed_at)
        VALUES ($1,$2,$3,'variant','external-variant','external-product',clock_timestamp())`, c.BrandID, c.ID, snapshotID)
	const insertAttribute = `INSERT INTO crm_observation_attributes
        (brand_id,connection_id,snapshot_id,offer_kind,external_id,position,attribute_id,name,value)
        VALUES ($1,$2,$3,'variant','external-variant',$4,'attribute-1','Size',$5)`
	exec(t, f.db, insertAttribute, c.BrandID, c.ID, snapshotID, 0, "")
	exec(t, f.db, insertAttribute, c.BrandID, c.ID, snapshotID, 1, "M")
	_, err = f.db.Exec(insertAttribute, c.BrandID, c.ID, snapshotID, 64, "L")
	if !errors.As(err, &constraint) || constraint.Code != "23514" {
		t.Fatalf("unbounded observation attribute position: %v", err)
	}
	_, err = f.db.Exec(insertAttribute, f.brands[1], c.ID, snapshotID, 0, "L")
	if !errors.As(err, &constraint) || constraint.Code != "23503" {
		t.Fatalf("unscoped observation attribute: %v", err)
	}
	_, err = f.db.Exec(`DELETE FROM crm_audit_events WHERE brand_id=$1 AND job_id=$2`, c.BrandID, job.ID)
	if !errors.As(err, &constraint) || constraint.Code != "55000" {
		t.Fatalf("mutable CRM audit event: %v", err)
	}
}

func TestPostgresCRMRecoveryCancelsJobWithoutOwner(t *testing.T) {
	f := newCRMFixture(t, crmProvider{})
	c := f.create(t, 0)
	q := postgresql.NewCRMQueue(f.db)
	job, err := q.Enqueue(f.ctx, f.owners[0], c.BrandID, c.ID, "lost-owner", sha256.Sum256([]byte("preview")))
	if err != nil {
		t.Fatal(err)
	}
	exec(t, f.db, `UPDATE brand_memberships SET role='staff' WHERE brand_id=$1 AND user_id=$2`, c.BrandID, f.owners[0])
	if n, err := q.Recover(f.ctx); err != nil || n != 1 {
		t.Fatalf("recovery for unauthorized job: %d %v", n, err)
	}
	var state string
	if err := f.db.Get(&state, `SELECT state FROM crm_jobs WHERE brand_id=$1 AND connection_id=$2 AND id=$3`,
		c.BrandID, c.ID, job.ID); err != nil || state != "cancelled" {
		t.Fatalf("job still reserves active slot: %s %v", state, err)
	}
}
