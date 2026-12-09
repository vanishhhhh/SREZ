package postgresql_test

import (
	"sync"
	"testing"

	"srez/internal/storage/postgresql"
)

func TestPostgresAddressBudgetsAreSharedAndAtomic(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	ctx := t.Context()
	budget := postgresql.NewAddressBudget(db)
	exec(t, db, `INSERT INTO address_suggestion_budgets VALUES
 ('user:test-user',date_trunc('minute',clock_timestamp()),29),
 ('ip:test-ip',date_trunc('minute',clock_timestamp()),59)`)
	var wg sync.WaitGroup
	type result struct {
		allowed bool
		err     error
	}
	results := make(chan result, 6)
	for range 6 {
		wg.Go(func() { allowed, err := budget.Reserve(ctx, "test-user", "test-ip"); results <- result{allowed, err} })
	}
	wg.Wait()
	close(results)
	accepted := 0
	for out := range results {
		pvmCheck(t, out.err)
		if out.allowed {
			accepted++
		}
	}
	if accepted != 1 {
		t.Fatal("concurrent budget limit", accepted)
	}
	var used int
	pvmCheck(t, db.Get(&used, "SELECT sum(used) FROM address_suggestion_budgets WHERE budget_key='global:day'"))
	if used != 1 {
		t.Fatal("rejected requests consumed global budget", used)
	}
	allowed, err := budget.Reserve(ctx, "other-user", "test-ip")
	pvmCheck(t, err)
	if allowed {
		t.Fatal("IP limit was bypassed with another account")
	}
	exec(t, db, "UPDATE address_suggestion_budgets SET used=9000 WHERE budget_key='global:day'")
	allowed, err = budget.Reserve(ctx, "other-user", "other-ip")
	pvmCheck(t, err)
	if allowed {
		t.Fatal("daily global limit was bypassed")
	}
}
