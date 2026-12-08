package postgresql_test

import (
	"errors"
	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
	"net/url"
	"os"
	"strings"
	"testing"

	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresOrderFinanceEvidence(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := postgresql.SyntheticFulfillmentTestContext(t.Context())
	enableSyntheticInventory(t, f, f.variant)
	order, bo := checkoutFulfillment(t, f, f.variant)
	a := approveSyntheticPayment(t, f, order)
	expectState := func(want string) {
		t.Helper()
		got, _, err := f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 20})
		pvmCheck(t, err)
		if len(got) != 1 || got[0].PaymentState != want {
			t.Fatalf("want %s, got %+v", want, got)
		}
	}
	expectState("paid")
	exec(t, f.db, "UPDATE payment_attempts SET provider_captured_at=NULL WHERE id=$1", a.ID)
	expectState("manual_review")
	exec(t, f.db, "UPDATE payment_attempts SET provider_captured_at=(SELECT paid_at FROM orders WHERE id=$2) WHERE id=$1", a.ID, order)
	expectState("paid")
	pvmCheck(t, applyShipmentCommand(t, f, bo, fulfillmentCommand(f, bo, 0, 1, entities.FulfillmentApprove), ctx))
	repo := postgresql.NewPayments(f.db)
	first, err := repo.BeginRefund(ctx, order, "finance-canceled", 0)
	pvmCheck(t, err)
	pvmCheck(t, repo.ApplyRefund(ctx, first, payments.ProviderRefund{ID: "first-canceled", PaymentID: a.ProviderID, Amount: first.Amount, Status: "canceled"}))
	expectState("manual_review")
	cancel := fulfillmentCommand(f, bo, 1, 2, entities.FulfillmentCancel)
	if err = applyShipmentCommand(t, f, bo, cancel, ctx); !errors.Is(err, usecase.ErrFulfillmentIneligible) {
		t.Fatal(err)
	}
	second, err := repo.BeginRefund(ctx, order, "finance-full", 0)
	pvmCheck(t, err)
	expectState("refund_pending")
	pvmCheck(t, repo.ApplyRefund(ctx, second, payments.ProviderRefund{ID: "second-succeeded", PaymentID: a.ProviderID, Amount: second.Amount, Status: "succeeded"}))
	expectState("refunded")
	assertOrderInventory(t, f, f.variant, 1, 0, 1, 2, "allocated")
	pvmCheck(t, applyShipmentCommand(t, f, bo, cancel, ctx))
	assertOrderInventory(t, f, f.variant, 1, 0, 0, 3, "released")
}

func TestPostgresRefundOperatorAudit(t *testing.T) {
	f := newPVMFixture(t, true)
	order, _ := checkoutFulfillment(t, f, f.variant)
	approveSyntheticPayment(t, f, order)
	users := usecase.NewUsers(postgresql.NewUsers(f.db))
	operator := managedUser(t, users, "personal_refund_operator")
	other := managedUser(t, users, "other_refund_operator")
	repo := postgresql.NewPayments(f.db)
	ctx := t.Context()
	key := "operator-" + strings.Repeat("x", 16)
	if _, err := repo.BeginOperatorRefund(ctx, f.owner, order, key, 1); !errors.Is(err, payments.ErrNotFound) {
		t.Fatal("owner without platform grant", err)
	}
	exec(t, f.db, "INSERT INTO payment_refund_operators VALUES($1),($2)", operator, other)
	refund, err := repo.BeginOperatorRefund(ctx, operator, order, key, 1)
	pvmCheck(t, err)
	replay, err := repo.BeginOperatorRefund(ctx, operator, order, key, 1)
	pvmCheck(t, err)
	if refund.ID != replay.ID || count(t, f.db, "payment_refund_operator_audit") != 1 {
		t.Fatal("refund replay duplicated")
	}
	if _, err = repo.BeginOperatorRefund(ctx, other, order, key, 1); !errors.Is(err, payments.ErrNotFound) {
		t.Fatal("operator replayed another grant", err)
	}
	if _, err = f.db.Exec("UPDATE payment_refund_operator_audit SET operator_id=$1", other); err == nil {
		t.Fatal("audit mutation allowed")
	}
	exec(t, f.db, "DELETE FROM payment_refund_operators WHERE user_id=$1", operator)
	if _, err = repo.BeginOperatorRefund(ctx, operator, order, key, 1); !errors.Is(err, payments.ErrNotFound) {
		t.Fatal("revoked operator replayed command", err)
	}
}

func TestPostgresFulfillmentEvidenceVerifierPrivileges(t *testing.T) {
	if os.Getenv("TEST_DISPOSABLE_PAYMENT_ROLES") != "1" {
		t.Skip("requires disposable PostgreSQL role provisioning")
	}
	f := newPVMFixture(t, true)
	order, bo := checkoutFulfillment(t, f, f.variant)
	approveSyntheticPayment(t, f, order)
	var schema string
	pvmCheck(t, f.db.Get(&schema, "SELECT current_schema()"))
	namespace := pq.QuoteIdentifier(schema)
	const login = "qa_fulfillment_verifier"
	exec(t, f.db, "CREATE ROLE "+login+" LOGIN PASSWORD 'synthetic-evidence-role'")
	t.Cleanup(func() {
		exec(t, f.db, "DROP OWNED BY "+login)
		exec(t, f.db, "DROP ROLE "+login)
	})
	exec(t, f.db, "GRANT USAGE ON SCHEMA "+namespace+" TO "+login)
	exec(t, f.db, `GRANT SELECT(id,order_id,brand_id) ON brand_orders TO `+login)
	exec(t, f.db, `GRANT SELECT(user_id,brand_id,role,status) ON brand_memberships TO `+login)
	exec(t, f.db, `GRANT SELECT(id,order_id,brand_id,product_variant_id,quantity) ON order_items TO `+login)
	exec(t, f.db, `GRANT SELECT(order_id,product_variant_id,quantity,consumed_at,released_at) ON order_reservations TO `+login)
	exec(t, f.db, `GRANT SELECT(id,is_demo,payment_sandbox) ON orders TO `+login)
	exec(t, f.db, `GRANT SELECT(singleton,demo) ON deployment_mode TO `+login)
	exec(t, f.db, `GRANT SELECT(order_item_id) ON inventory_obligations TO `+login)
	exec(t, f.db, `GRANT SELECT(order_id,variant_id) ON legacy_fulfillment_resolutions TO `+login)
	exec(t, f.db, `GRANT INSERT(id,brand_order_id,actor_user_id,action,provenance,variant_id,record_digest),
 SELECT(id,recorded_by,recorded_at) ON fulfillment_operator_evidence TO `+login)
	dsn, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	pvmCheck(t, err)
	dsn.User = url.UserPassword(login, "synthetic-evidence-role")
	query := dsn.Query()
	query.Set("search_path", schema)
	dsn.RawQuery = query.Encode()
	verifier, err := sqlx.ConnectContext(t.Context(), "postgres", dsn.String())
	pvmCheck(t, err)
	defer verifier.Close()
	sql, err := os.ReadFile("../../../scripts/record-fulfillment-evidence.sql")
	pvmCheck(t, err)
	rows, err := verifier.Queryx(string(sql), "27000000-0000-4000-8000-000000000001", bo, f.owner, f.variant, "verified_other_resolution", strings.Repeat("a", 64))
	pvmCheck(t, err)
	defer rows.Close()
	var id, actor string
	var recordedAt any
	if !rows.Next() {
		t.Fatal("no evidence recorded")
	}
	pvmCheck(t, rows.Scan(&id, &actor, &recordedAt))
	pvmCheck(t, rows.Close())
	if actor != login {
		t.Fatal("verifier principal was not recorded")
	}
	for _, statement := range []string{
		"SELECT recipient_name FROM order_delivery_snapshots",
		"UPDATE payment_attempts SET status='canceled'",
		"UPDATE inventory_balances SET on_hand=0",
		"DELETE FROM fulfillment_operator_evidence",
		"UPDATE fulfillment_operator_evidence SET recorded_by='another'",
	} {
		if _, err := verifier.Exec(statement); err == nil {
			t.Fatalf("forbidden verifier privilege: %s", statement)
		}
	}
}

func TestPostgresPaymentClaimsOnlyNextOperation(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	repo := postgresql.NewPayments(f.db)
	exec(t, f.db, "UPDATE product_variants SET stock=2 WHERE id=$1", f.variant)
	for _, id := range []string{strings.Repeat("c", 32), strings.Repeat("d", 32)} {
		order, _ := checkoutFulfillment(t, f, f.variant)
		_, err := repo.Begin(ctx, f.owner, order, id, "return")
		pvmCheck(t, err)
	}
	exec(t, f.db, "UPDATE payment_attempts SET next_check_at=clock_timestamp()-interval '1 second'")
	first, err := repo.Due(ctx)
	pvmCheck(t, err)
	second, err := repo.Due(ctx)
	pvmCheck(t, err)
	if len(first) != 1 || len(second) != 1 || first[0].ID == second[0].ID {
		t.Fatal("an interrupted caller leased work it would never process")
	}
}
