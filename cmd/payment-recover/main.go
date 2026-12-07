// payment-recover binds verified sandbox payment identity without changing state.
package main

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
)

func run() error {
	shop, key := os.Getenv("SREZ_YOOKASSA_SHOP_ID"), os.Getenv("SREZ_YOOKASSA_SECRET_KEY")
	if len(os.Args) != 3 || !regexp.MustCompile(`^[0-9]{1,24}$`).MatchString(shop) ||
		len(key) < 16 || !strings.HasPrefix(key, "test_") || os.Getenv("SREZ_PAYMENTS_MODE") != "test" ||
		os.Getenv("DATABASE_URL") == "" {
		return fmt.Errorf("invalid recovery arguments or sandbox configuration")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	db, err := sqlx.ConnectContext(ctx, "postgres", os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close()
	store := postgresql.NewPayments(db)
	attempt, err := store.RecoveryAttempt(ctx, os.Args[1])
	if err != nil {
		return err
	}
	service := payments.New(store, payments.NewYooKassa(shop, key), "", shop)
	evidence, err := service.VerifyRecovery(ctx, attempt, os.Args[2])
	if err != nil {
		return err
	}
	return store.BindRecovery(ctx, attempt, evidence)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "Recovery refused or unavailable. Check sandbox configuration, operator grant, operation and provider evidence.")
		os.Exit(1)
	}
	fmt.Println("Verified provider identity bound; reconciliation scheduled.")
}
