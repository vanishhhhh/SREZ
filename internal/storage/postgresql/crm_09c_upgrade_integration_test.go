package postgresql_test

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"testing"

	"srez/migrations"
)

func TestPostgresCRM09CUpgradePreservesMoySklad(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	exec(t, db, `CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
	names, err := filepath.Glob(filepath.Join(migrationsDir, "*.sql"))
	pvmCheck(t, err)
	sort.Strings(names)
	for _, path := range names {
		name := filepath.Base(path)
		if name >= "047_" {
			break
		}
		body, err := os.ReadFile(path)
		pvmCheck(t, err)
		exec(t, db, string(body))
		exec(t, db, `INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)`, name, fmt.Sprintf("%x", sha256.Sum256(body)))
	}

	var brand, owner, conn, product int64
	pvmCheck(t, db.Get(&brand, `INSERT INTO brands(name,status,created_at,updated_at) VALUES('Synthetic CRM migration brand','draft',now(),now()) RETURNING id`))
	pvmCheck(t, db.Get(&owner, `INSERT INTO users(email,username,display_name,password_hash,created_at,updated_at) VALUES('crm.upgrade@example.invalid','crm_upgrade','Synthetic CRM migration user','!',now(),now()) RETURNING id`))
	pvmCheck(t, db.Get(&conn, `INSERT INTO crm_connections(brand_id,provider,external_account_id,state,config_generation,credential_generation,diagnostic) VALUES($1,'moysklad','00000000-0000-4000-8000-000000000001','active',2,3,'ok') RETURNING id`, brand))
	pvmCheck(t, db.Get(&product, `INSERT INTO products(brand_id,name,price_kopecks,status,created_at,updated_at) VALUES($1,'Synthetic CRM product',100,'draft',now(),now()) RETURNING id`, brand))
	exec(t, db, `INSERT INTO crm_credentials(brand_id,connection_id,provider,generation,envelope_version,algorithm,key_id,nonce,ciphertext)
	VALUES($1,$2,'moysklad',3,1,'AES-256-GCM','synthetic',decode(repeat('aa',12),'hex'),decode(repeat('bb',40),'hex'))`, brand, conn)
	exec(t, db, `INSERT INTO crm_provider_settings(brand_id,connection_id,store_ids,price_type_id,currency_id)
	VALUES($1,$2,ARRAY['00000000-0000-4000-8000-000000000002']::uuid[],'00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004')`, brand, conn)
	exec(t, db, `INSERT INTO crm_external_ids(brand_id,connection_id,kind,external_id,product_id) VALUES($1,$2,'product','synthetic-product',$3)`, brand, conn, product)
	exec(t, db, `INSERT INTO crm_jobs(brand_id,connection_id,requested_by,operation,idempotency_key,request_hash,config_generation,credential_generation)
	VALUES($1,$2,$3,'preview','synthetic-before-047',decode(repeat('cc',32),'hex'),2,3)`, brand, conn, owner)

	snapshot := func() string {
		t.Helper()
		var value string
		pvmCheck(t, db.Get(&value, `SELECT jsonb_build_array(
		    (SELECT to_jsonb(c)-'portal_account_id' FROM crm_connections c WHERE brand_id=$1 AND id=$2),
		    (SELECT to_jsonb(c) FROM crm_credentials c WHERE brand_id=$1 AND connection_id=$2),
		    (SELECT to_jsonb(s) FROM crm_provider_settings s WHERE brand_id=$1 AND connection_id=$2),
		    (SELECT to_jsonb(e) FROM crm_external_ids e WHERE brand_id=$1 AND connection_id=$2),
		    (SELECT to_jsonb(j) FROM crm_jobs j WHERE brand_id=$1 AND connection_id=$2)
		)::text`, brand, conn))
		return value
	}
	before := snapshot()
	pvmCheck(t, migrations.Apply(ctx, db))
	pvmCheck(t, migrations.Apply(ctx, db))
	if after := snapshot(); after != before {
		t.Fatal("047–050 upgrade changed existing synthetic MoySklad rows")
	}
	var ok bool
	pvmCheck(t, db.Get(&ok, `SELECT portal_account_id IS NULL FROM crm_connections WHERE brand_id=$1 AND id=$2`, brand, conn))
	if !ok {
		t.Fatal("legacy MoySklad connection has a portal account")
	}
	pvmCheck(t, db.Get(&ok, `SELECT count(*)=4 FROM schema_migrations WHERE version IN
	('047_crm_multi_provider.sql','048_crm_bitrix24_settings.sql','049_crm_export_preview.sql','050_crm_simulated_deals.sql')`))
	if !ok {
		t.Fatal("expected all CRM-09C migration versions")
	}
}
