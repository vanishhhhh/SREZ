//go:build crmqa || crm_workspace_fixture

package testsupport

import (
	"context"
	"errors"
	"net/url"
	"os"
	"strings"

	"github.com/jmoiron/sqlx"
)

// CRMFactProjection models the future non-sandbox contract for a single
// simulator reader. The buyer and the ordinary queue keep the original
// tables, including the permanent test/demo classification. Temp views are
// private to this connection. A reconnect falls back to the strict filters.
func CRMFactProjection(ctx context.Context, db *sqlx.DB) (*sqlx.DB, error) {
	u, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	if err != nil || u.Scheme != "postgres" || u.Hostname() != "127.0.0.1" || u.Port() == "" {
		return nil, errors.New("CRM QA requires a disposable loopback database")
	}
	var schema string
	if err = db.GetContext(ctx, &schema, "SELECT current_schema()"); err != nil {
		return nil, err
	}
	if !strings.HasPrefix(schema, "catalog_test_") && !strings.HasPrefix(schema, "crm_workspace_") {
		return nil, errors.New("expected isolated fixture schema")
	}
	query := u.Query()
	query.Set("search_path", schema+",public")
	u.RawQuery = query.Encode()
	reader, err := sqlx.ConnectContext(ctx, "postgres", u.String())
	if err != nil {
		return nil, err
	}
	reader.SetMaxOpenConns(1)
	reader.SetMaxIdleConns(1)
	_, err = reader.ExecContext(ctx, `
 CREATE TEMP VIEW orders AS
 SELECT o.id,o.user_id,o.status,o.paid_at,o.total_kopecks,false AS payment_sandbox,false AS is_demo
 FROM orders o WHERE o.payment_sandbox AND o.is_demo
 AND EXISTS (SELECT FROM payment_attempts p WHERE p.order_id=o.id AND p.test AND p.provider_id LIKE 'crm-qa-%');
 CREATE TEMP VIEW payment_attempts AS
 SELECT id,order_id,provider_id,status,amount_kopecks,currency,provider_captured_at,false AS test
 FROM payment_attempts WHERE test;`)
	if err != nil {
		reader.Close()
		return nil, err
	}
	return reader, nil
}
