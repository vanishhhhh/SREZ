//go:build marketqa

package main

import (
	"context"
	"crypto/rand"
	"errors"
	"github.com/jmoiron/sqlx"
	"os"
	"testing"
	"time"

	"srez/internal/payments"
	"srez/internal/security"
)

func TestDistinctLogins(t *testing.T) {
	seed := make([]byte, 32)
	if _, err := rand.Read(seed); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, name := range accounts() {
		p := credential(seed, name)
		if !security.ValidPassword(p) || seen[p] {
			t.Fatalf("invalid or duplicate password for %s", name)
		}
		seen[p] = true
	}
	if len(seen) != 15 {
		t.Fatal("unexpected account count")
	}
}

func TestFixtureComposition(t *testing.T) {
	orders := cases()
	if len(orders) != 30 || len(catalog) != 15 {
		t.Fatal("unexpected fixture size")
	}
	seen := map[int]bool{}
	states := map[string]bool{}
	for _, order := range orders {
		states[order.scenario] = true
		for _, id := range order.products {
			seen[id] = true
		}
	}
	for i := range catalog {
		if !seen[i+1] {
			t.Errorf("unused SKU %d", i+1)
		}
	}
	for _, name := range []string{"paid", "promo", "unpaid", "cancelled", "full", "partial", "unknown", "manual", "pending", "promo-refund"} {
		if !states[name] {
			t.Error("missing", name)
		}
	}
	for _, n := range []int{1, 10, 12, 15} {
		order := orders[n-1]
		if len(order.products) != 3 || order.quantity != 1 {
			t.Fatal("three-item case", n)
		}
		for i, id := range order.products {
			if id != 1+i*5 || catalog[id-1].price != int64((i+1)*500000) {
				t.Fatal("wrong control line", id)
			}
		}
	}
}

// No Apply or View implementation: a mismatched reply must never reach either.
type rejectStore struct{ payments.Store }

func (rejectStore) Begin(_ context.Context, buyer, id int64, key, url string) (payments.Attempt, error) {
	return payments.Attempt{OrderID: id, ID: key, Amount: 3000000, Created: time.Now()}, nil
}

type wrongReply struct {
	simulator
	change func(*payments.ProviderPayment)
}

func (w *wrongReply) Create(ctx context.Context, a payments.Attempt) (payments.ProviderPayment, error) {
	p, err := w.simulator.Create(ctx, a)
	w.change(&p)
	return p, err
}

func TestSimulatorDoesNotBypassProviderChecks(t *testing.T) {
	for name, change := range map[string]func(*payments.ProviderPayment){
		"shop":     func(p *payments.ProviderPayment) { p.ShopID = "other" },
		"amount":   func(p *payments.ProviderPayment) { p.Amount++ },
		"order":    func(p *payments.ProviderPayment) { p.OrderID = "2" },
		"attempt":  func(p *payments.ProviderPayment) { p.AttemptID = "wrong" },
		"test":     func(p *payments.ProviderPayment) { p.Test = false },
		"provider": func(p *payments.ProviderPayment) { p.ID = "" },
	} {
		t.Run(name, func(t *testing.T) {
			svc := payments.New(rejectStore{}, &wrongReply{change: change}, "http://localhost:5186/orders", shop)
			if _, err := svc.Begin(t.Context(), 6, 1); !errors.Is(err, payments.ErrProvider) {
				t.Fatalf("reply accepted: %v", err)
			}
		})
	}
}

func TestPostgresFixtureRoles(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("requires disposable database")
	}
	db, err := sqlx.Connect("postgres", url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx, err := db.Beginx()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	tx.MustExec("CREATE TEMP TABLE platform_roles(user_id bigint PRIMARY KEY,role text);INSERT INTO platform_roles VALUES(4,'platform_admin'),(5,'finance_operator')")
	if err = checkStaff(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{"INSERT INTO platform_roles VALUES(15,'platform_viewer')", "DELETE FROM platform_roles WHERE user_id IN (5,15)", "INSERT INTO platform_roles VALUES(5,'platform_viewer')"} {
		tx.MustExec(q)
		if err = checkStaff(t.Context(), tx); err == nil {
			t.Fatal("unexpected roles accepted")
		}
	}
}
