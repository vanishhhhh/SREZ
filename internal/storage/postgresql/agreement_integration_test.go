package postgresql_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jmoiron/sqlx"

	"srez/internal/security"
	"srez/internal/testsupport"
	"srez/internal/usecase"
)

func TestAgreementMigrationPreservesLegacyLogin(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "021_")
	checkLegacyLoginUpgrade(t, db)
}

func TestSEC01UpgradeFrom054(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "055_defer_username.sql")
	checkLegacyLoginUpgrade(t, db)
}

func checkLegacyLoginUpgrade(t *testing.T, db *sqlx.DB) {
	t.Helper()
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
	exec(t, db, `INSERT INTO users(email,username,display_name,password_hash,created_at,updated_at,email_verification_required) VALUES('pending@example.com','pending_migration','Pending',$1,now(),now(),true)`, hash)
	auth, _, inbox := testsupport.NewAuth(db, passwords, tokens)
	if _, err := auth.Login(ctx, "legacy_migration", "legacy test password"); err != nil {
		t.Fatalf("before migration: %v", err)
	}
	migrate(t, db)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	var unset bool
	if err := db.Get(&unset, `SELECT agreement_version IS NULL AND agreement_accepted_at IS NULL FROM users WHERE username='legacy_migration'`); err != nil || !unset {
		t.Fatalf("legacy consent changed: %v", err)
	}
	if _, err := auth.Login(ctx, "legacy_migration", "legacy test password"); err != nil {
		t.Fatalf("after migration: %v", err)
	}

	// The same migration must preserve both forms of historical registration.
	for _, name := range []string{"legacy_migration", "pending_migration"} {
		if err := auth.ResendVerification(ctx, name, "127.0.0.1"); err != nil {
			t.Fatal(err)
		}
	}
	raw := inbox.Token("pending@example.com")
	if err := auth.VerifyEmail(ctx, raw, "", ""); !errors.Is(err, usecase.ErrVerificationPassword) {
		t.Fatal("old pending activated without owner password", err)
	}
	if err := auth.VerifyEmail(ctx, raw, "new owner password", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := auth.Login(ctx, "pending_migration", "legacy test password"); !errors.Is(err, usecase.ErrAuth) {
		t.Fatal("previous password still active", err)
	}
	if _, err := auth.Login(ctx, "pending_migration", "new owner password"); err != nil {
		t.Fatal(err)
	}
	raw = inbox.Token("legacy-migration@example.com")
	if err := auth.VerifyEmail(ctx, raw, "must not replace password", "new_username"); err != nil {
		t.Fatal(err)
	}
	if _, err := auth.Login(ctx, "legacy_migration", "legacy test password"); err != nil {
		t.Fatal("voluntary verification changed credentials", err)
	}
}
