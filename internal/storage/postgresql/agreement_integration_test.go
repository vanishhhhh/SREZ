package postgresql_test

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"strings"
	"testing"

	"srez/internal/security"
	"srez/internal/testsupport"
)

func TestAgreementMigrationPreservesLegacyLogin(t *testing.T) {
	db := testDB(t)
	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		t.Fatal(err)
	}
	exec(t, db, `CREATE TABLE schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".sql") || name >= "021_" {
			continue
		}
		body, err := os.ReadFile(migrationsDir + "/" + name)
		if err != nil {
			t.Fatal(err)
		}
		exec(t, db, string(body))
		exec(t, db, `INSERT INTO schema_migrations(version, checksum) VALUES($1,$2)`, name, fmt.Sprintf("%x", sha256.Sum256(body)))
	}
	ctx := context.Background()
	passwords := security.NewPasswords(1)
	hash, err := passwords.Hash(ctx, "legacy test password")
	if err != nil {
		t.Fatal(err)
	}
	exec(t, db, `INSERT INTO users(email,username,display_name,password_hash,created_at,updated_at) VALUES('legacy-migration@example.com','legacy_migration','Legacy',$1,now(),now())`, hash)
	tokens, err := security.NewTokens([]byte(strings.Repeat("a", 32)), []byte(strings.Repeat("b", 32)), "srez", "api")
	if err != nil {
		t.Fatal(err)
	}
	auth, _, _ := testsupport.NewAuth(db, passwords, tokens)
	if _, err := auth.Login(ctx, "legacy_migration", "legacy test password"); err != nil {
		t.Fatalf("before migration: %v", err)
	}
	migrate(t, db)
	var unset bool
	if err := db.Get(&unset, `SELECT agreement_version IS NULL AND agreement_accepted_at IS NULL FROM users WHERE username='legacy_migration'`); err != nil || !unset {
		t.Fatalf("legacy consent changed: %v", err)
	}
	if _, err := auth.Login(ctx, "legacy_migration", "legacy test password"); err != nil {
		t.Fatalf("after migration: %v", err)
	}
}
