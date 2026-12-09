// payment-recover submits a sandbox provider candidate for trusted verification.
package main

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"time"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"
	"srez/internal/storage/postgresql"
)

var recoveryID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

func run() error {
	if len(os.Args) != 3 || len(os.Args[1]) != 32 || !recoveryID.MatchString(os.Args[1]) ||
		!recoveryID.MatchString(os.Args[2]) || os.Getenv("DATABASE_URL") == "" {
		return fmt.Errorf("invalid recovery arguments or PostgreSQL configuration")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	db, err := sqlx.ConnectContext(ctx, "postgres", os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close()
	return postgresql.NewPayments(db).RequestRecovery(ctx, os.Args[1], os.Args[2])
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "Recovery request refused or unavailable. Check sandbox access and arguments.")
		os.Exit(1)
	}
	fmt.Println("Recovery candidate submitted. Confirm the outcome in the operator audit.")
}
