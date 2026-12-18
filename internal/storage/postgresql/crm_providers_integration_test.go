package postgresql_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/integration"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

// No HTTP transport. Only this test binary has a portal checker.
type fixturePortal struct{ calls int }

func (*fixturePortal) Provider() integration.ProviderID { return integration.Bitrix24 }
func (p *fixturePortal) CheckConnection(ctx context.Context, cfg integration.ConnectionConfig, secret integration.Credentials) (integration.ConnectionIdentity, error) {
	release, err := integration.OpenRequestGate(ctx, cfg.ExpectedAccount)
	if err != nil {
		return integration.ConnectionIdentity{}, err
	}
	defer release(0)
	p.calls++
	if len(cfg.Stores) > 0 || cfg.CurrencyID != "" || cfg.PriceType != "" {
		return integration.ConnectionIdentity{}, errors.New("unexpected catalog settings")
	}
	domain := "pilot.example.test"
	if secret.Secret() == crmToken+"-other" {
		domain = "other.example.test"
	}
	return integration.ConnectionIdentity{Provider: p.Provider(), VerifiedDomain: domain}, nil
}

func TestPostgresCRMPortalIsolation(t *testing.T) {
	portal := &fixturePortal{}
	f := newCRMFixture(t, crmProvider{}, portal)
	ctx, brand, owner := f.ctx, f.brands[0], f.owners[0]
	queue := postgresql.NewCRMQueue(f.db)
	f.crm.ConfigureSync(queue, true)
	f.crm.ConfigureImport(postgresql.NewCRMImports(f.db))
	create := func(index int) (usecase.CRMConnection, error) {
		return f.crm.Create(ctx, f.owners[index], f.brands[index], integration.Bitrix24, usecase.CRMSettings{}, integration.BearerToken(crmToken))
	}
	if _, err := create(0); !errors.Is(err, entities.ErrInvalidValue) || portal.calls != 0 {
		t.Fatal("portal enabled by default")
	}
	f.crm.ConfigureBitrix24([]int64{brand})
	if _, err := create(1); !errors.Is(err, entities.ErrInvalidValue) || portal.calls != 0 {
		t.Fatal("pilot leaked to second brand")
	}
	if _, err := f.crm.Create(ctx, owner, brand, integration.Bitrix24, crmTestSettings, integration.BearerToken(crmToken)); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatal("portal accepted catalog settings")
	}
	legacy := f.create(t, 0)
	c, err := create(0)
	if err != nil || c.Account == "" || c.Account == legacy.Account || !c.Capabilities.Check || c.Capabilities.Catalog || c.Capabilities.Import || c.Capabilities.Deals {
		t.Fatalf("portal: %+v %v", c, err)
	}
	rows, err := f.crm.List(ctx, owner, brand, 0)
	if err != nil || len(rows) != 2 || !rows[0].Capabilities.Catalog || rows[1].ID != c.ID || count(t, f.db, "crm_provider_settings") != 1 {
		t.Fatalf("mixed list %v %v", rows, err)
	}
	path := fmt.Sprintf("/workspace/brands/%d/crm/connections/%d", brand, c.ID)
	h := crmDiscoveryHandler(t, f)
	res := crmDiscoveryCall(t, h, "GET", path, "", f.access[0])
	if res.Code != 200 || strings.Contains(res.Body.String(), "pilot.example.test") || strings.Contains(res.Body.String(), `"settings"`) || !strings.Contains(res.Body.String(), `"catalog":false`) {
		t.Fatalf("portal response %s", res.Body.String())
	}
	if res := crmDiscoveryCall(t, h, "GET", path, "", f.access[1]); res.Code != 404 {
		t.Fatalf("foreign owner got %d", res.Code)
	}
	if _, err = f.crm.StartSync(ctx, owner, brand, c.ID, "bad-job"); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatalf("start: %v", err)
	}
	if _, err = queue.Enqueue(ctx, owner, brand, c.ID, "bad-job", [32]byte{}); !errors.Is(err, usecase.ErrResourceHidden) || count(t, f.db, "crm_jobs") != 0 {
		t.Fatalf("queue: %v", err)
	}
	if _, err = f.crm.ImportPreview(ctx, usecase.ImportScope{Brand: brand, Actor: owner, Connection: c.ID, Snapshot: 1}, ""); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatalf("import: %v", err)
	}
	if _, err = f.crm.SetSettings(ctx, owner, brand, c.ID, crmTestSettings); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatalf("settings: %v", err)
	}
	reopen := func() {
		exec(t, f.db, "UPDATE crm_portal_verification_limits SET available_at=now() WHERE brand_id=$1", brand)
	}
	reopen()
	if _, err = create(0); !errors.Is(err, usecase.ErrConflict) {
		t.Fatalf("duplicate connection: %v", err)
	}
	reopen()
	var mismatch *integration.Error
	if _, err = f.crm.ReplaceCredentials(ctx, owner, brand, c.ID, integration.BearerToken(crmToken+"-other")); !errors.As(err, &mismatch) || mismatch.Code != integration.AccountMismatch {
		t.Fatalf("portal changed: %v", err)
	}
	reopen()
	rotated, err := f.crm.ReplaceCredentials(ctx, owner, brand, c.ID, integration.BearerToken(crmToken+"-new"))
	if err != nil || rotated.Account != c.Account || rotated.CredentialGeneration != 2 {
		t.Fatalf("rotation: %+v %v", rotated, err)
	}
	reopen()
	if checked, err := f.crm.Check(ctx, owner, brand, c.ID); err != nil || checked.Diagnostic != "ok" {
		t.Fatalf("check: %v %v", checked, err)
	}
	if _, err = f.crm.Disconnect(ctx, owner, brand, c.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err = f.crm.Disconnect(ctx, owner, brand, c.ID, true); err != nil {
		t.Fatal(err)
	}
	reopen()
	next, err := create(0)
	if err != nil || next.ID == c.ID || next.Account != c.Account || count(t, f.db, "crm_provider_accounts") != 1 {
		t.Fatalf("reconnect: %v %v", next, err)
	}
	f.crm.ConfigureBitrix24(f.brands[:])
	other, err := create(1)
	if err != nil || other.Account == next.Account {
		t.Fatalf("brand identity: %v %v", other, err)
	}
	exec(t, f.db, "UPDATE crm_portal_verification_limits SET available_at=now()")
	if _, err = f.crm.Check(ctx, f.owners[1], f.brands[1], other.ID); err != nil {
		t.Fatal(err)
	}
	var quotas int
	if err = f.db.Get(&quotas, "SELECT count(*) FROM crm_provider_quota WHERE provider='bitrix24' AND quota_key<>'unverified'"); err != nil || quotas != 1 {
		t.Fatalf("expected one portal quota across both brands: %d %v", quotas, err)
	}
	if _, err = f.db.Exec("UPDATE crm_connections SET external_account_id=$1,portal_account_id=$1 WHERE brand_id=$2 AND id=$3", next.Account, other.BrandID, other.ID); err == nil {
		t.Fatal("cross-brand account accepted")
	}
	f.crm.ConfigureBitrix24(nil)
	saved, err := f.crm.Get(ctx, owner, brand, next.ID)
	if err != nil || saved.Capabilities.Check || saved.Account != next.Account {
		t.Fatal("disabled provider must remain readable")
	}
	if _, err = f.crm.Check(ctx, owner, brand, next.ID); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("disabled checker dispatched")
	}
	f.reopenVerification(t, 0)
	if checked, err := f.crm.Check(ctx, owner, brand, legacy.ID); err != nil || checked.Diagnostic != "ok" {
		t.Fatal("portal lifecycle affected MoySklad", err)
	}
}

func TestPostgresCRMUpgradeFrom046(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "047_")
	// Schema 046 predates pending_username. Seed a legacy owner without current registration.
	ctx := context.Background()
	var owner int64
	if err := db.Get(&owner, `INSERT INTO users(email,username,display_name,password_hash,created_at,updated_at)
 VALUES ('crm_alpha@example.test','crm_alpha','CRM owner','disabled',now(),now()) RETURNING id`); err != nil {
		t.Fatal(err)
	}
	b, err := usecase.NewManagement(postgresql.NewManagement(db)).CreateBrand(ctx, owner, "CRM test brand", "crm-alpha")
	if err != nil {
		t.Fatal(err)
	}
	brand := b.ID()
	var id int64
	if err := db.Get(&id, `INSERT INTO crm_connections(brand_id,provider,external_account_id,state,diagnostic)
 VALUES ($1,'moysklad',$2,'active','ok') RETURNING id`, brand, crmAccountA); err != nil {
		t.Fatal(err)
	}
	exec(t, db, `INSERT INTO crm_provider_settings(brand_id,connection_id,store_ids,price_type_id,currency_id)
 VALUES ($1,$2,$3,$4,$5)`, brand, id, pq.Array(crmTestSettings.Stores), crmTestSettings.PriceType, crmTestSettings.CurrencyID)
	keys, err := integration.ParseCredentialKeys("current", "current:"+base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32)))
	if err != nil {
		t.Fatal(err)
	}
	e, err := keys.Seal(integration.CredentialScope{BrandID: brand, ConnectionID: id, Provider: integration.MoySklad, Generation: 1}, integration.BearerToken(crmToken))
	if err != nil {
		t.Fatal(err)
	}
	exec(t, db, `INSERT INTO crm_credentials(brand_id,connection_id,provider,generation,envelope_version,algorithm,key_id,nonce,ciphertext)
 VALUES($1,$2,'moysklad',1,$3,$4,$5,$6,$7)`, brand, id, e.Version, e.Algorithm, e.KeyID, e.Nonce, e.Ciphertext)
	exec(t, db, `INSERT INTO crm_jobs(brand_id,connection_id,requested_by,operation,idempotency_key,request_hash,config_generation,credential_generation,state,finished_at)
 VALUES($1,$2,$3,'preview','old',$4,1,1,'succeeded',now())`, brand, id, owner, make([]byte, 32))
	exec(t, db, `INSERT INTO crm_snapshots(brand_id,connection_id,job_id,config_generation,credential_generation,contract_version,
 adapter_version,store_ids,price_type_id,currency_id,started_at,finished_at)
 SELECT s.brand_id,s.connection_id,j.id,1,1,1,'moysklad/1.2',store_ids,price_type_id,currency_id,now(),now()
 FROM crm_provider_settings s JOIN crm_jobs j USING(brand_id,connection_id)`)
	exec(t, db, `WITH draft AS (INSERT INTO products(brand_id,name,price_kopecks,status,created_at,updated_at)
 VALUES($1,'Legacy',0,'draft',now(),now()) RETURNING id)
 INSERT INTO crm_external_ids(brand_id,connection_id,kind,external_id,product_id)
 SELECT $1,$2,'product','old',id FROM draft`, brand, id)
	migrate(t, db)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	registry, err := integration.NewRegistry(crmProvider{})
	if err != nil {
		t.Fatal(err)
	}
	crm := usecase.NewCRM(postgresql.NewCRM(db), registry, keys, []int64{brand})
	checked, err := crm.Check(ctx, owner, brand, id)
	if err != nil || checked.Diagnostic != "ok" || checked.Account != crmAccountA || checked.LastSyncedAt == nil {
		t.Fatalf("legacy verification %v %v", checked, err)
	}
	for _, table := range []string{"crm_jobs", "crm_snapshots", "crm_external_ids", "crm_credentials", "crm_provider_settings"} {
		if count(t, db, table) != 1 {
			t.Fatal("lost " + table)
		}
	}
	var same bool
	if err = db.Get(&same, `SELECT ciphertext=$1 AND nonce=$2 FROM crm_credentials`, e.Ciphertext, e.Nonce); err != nil || !same {
		t.Fatal("legacy envelope changed")
	}
}
