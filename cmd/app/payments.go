package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
	"srez/internal/config"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
)

var testShopID = regexp.MustCompile(`^[0-9]{1,24}$`)

const sandboxDatabase = "srez_payments_sandbox"

func demoEnabled() (bool, error) {
	switch os.Getenv("SREZ_DEMO_MODE") {
	case "", "false":
		return false, nil
	case "true":
		return true, nil
	default:
		return false, fmt.Errorf("SREZ_DEMO_MODE must be true or false")
	}
}

func allowedPaymentDatabase(database string, demo bool) bool {
	return database == sandboxDatabase || (demo && database == "srez")
}

func paymentsEnabled() (bool, error) {
	switch os.Getenv("SREZ_PAYMENTS_ENABLED") {
	case "", "false":
		return false, nil
	case "true":
		return true, nil
	default:
		return false, fmt.Errorf("SREZ_PAYMENTS_ENABLED must be true or false")
	}
}

func reconciliationEnabled(creation bool) (bool, error) {
	switch os.Getenv("SREZ_PAYMENTS_RECONCILIATION_ENABLED") {
	case "":
		return creation, nil
	case "true":
		return true, nil
	case "false":
		if !creation {
			return false, nil
		}
	}
	return false, fmt.Errorf("invalid payments reconciliation configuration")
}

func allowedDemoOrigin(public, paymentReturn string) bool {
	return public == paymentReturn && (public == config.StoreOrigin || public == "https://srez.remz.biz")
}

func buildPayments(db *sqlx.DB, auth config.Auth) (*payments.Service, string, error) {
	enabled, err := paymentsEnabled()
	if err != nil {
		return nil, "", err
	}
	reconcile, err := reconciliationEnabled(enabled)
	if err != nil || !reconcile {
		return nil, "", err
	}
	shop, key := os.Getenv("SREZ_YOOKASSA_SHOP_ID"), os.Getenv("SREZ_YOOKASSA_SECRET_KEY")
	demo, err := demoEnabled()
	if err != nil {
		return nil, "", err
	}
	if os.Getenv("SREZ_PAYMENTS_MODE") != "test" || os.Getenv("SREZ_PAYMENT_PROVIDER") != "yookassa" ||
		!testShopID.MatchString(shop) || !strings.HasPrefix(key, "test_") || len(key) < 16 {
		return nil, "", fmt.Errorf("payments require YooKassa test shop configuration")
	}
	origin, err := url.Parse(os.Getenv("SREZ_YOOKASSA_RETURN_ORIGIN"))
	if err != nil || origin.User != nil || origin.Host == "" || (origin.Path != "" && origin.Path != "/") ||
		origin.RawQuery != "" || origin.ForceQuery || origin.Fragment != "" || origin.Opaque != "" ||
		(origin.Scheme != "https" && !(origin.Scheme == "http" && (origin.Hostname() == "localhost" || origin.Hostname() == "127.0.0.1"))) ||
		(!demo && (strings.EqualFold(strings.TrimSuffix(origin.Hostname(), "."), "srez.remz.biz") || strings.Contains(strings.ToLower(auth.Origin), "srez.remz.biz"))) ||
		(demo && !allowedDemoOrigin(auth.Origin, origin.String())) {
		return nil, "", fmt.Errorf("payments require a sandbox frontend origin")
	}
	operator := os.Getenv("SREZ_PAYMENT_OPERATOR_TOKEN")
	if operator != "" && (len(operator) < 32 || strings.ContainsAny(operator, " \t\r\n") || operator == key) {
		return nil, "", fmt.Errorf("invalid sandbox refund operator token")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var database string
	if err = db.GetContext(ctx, &database, "SELECT current_database()"); err != nil || !allowedPaymentDatabase(database, demo) {
		return nil, "", fmt.Errorf("payments require an authorized test database")
	}
	service := payments.New(postgresql.NewYooKassaTestPayments(db), payments.NewYooKassa(shop, key), strings.TrimSuffix(origin.String(), "/")+"/orders", shop)
	if !enabled {
		service = service.ReconciliationOnly()
	}
	return service, operator, nil
}
