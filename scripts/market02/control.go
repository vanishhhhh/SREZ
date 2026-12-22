//go:build marketqa

package main

import (
	"context"
	"fmt"
	"github.com/jmoiron/sqlx"
	"srez/internal/entities"
	"srez/internal/security"
	pg "srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"srez/migrations"
)

// Separate cluster and schema. This path never invokes the simulator or the cleanup code.
func providerOrder(ctx context.Context, seed []byte) error {
	db, err := sqlx.ConnectContext(ctx, "postgres", "host=/var/run/postgresql port=5432 dbname=srez_payments_sandbox user=srez sslmode=disable search_path=public connect_timeout=3")
	if err != nil {
		return err
	}
	defer db.Close()
	conn, err := db.Connx(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	var ok bool
	if err = conn.GetContext(ctx, &ok, `SELECT current_database()='srez_payments_sandbox' AND current_user='srez'
 AND inet_server_addr() IS NULL AND current_setting('cluster_name')='srez_platform_provider_qa'
 AND to_regnamespace('market02') IS NULL AND pg_try_advisory_lock(20930212)`); err != nil || !ok {
		return fmt.Errorf("provider QA guard failed")
	}
	if err = migrations.Apply(ctx, db); err != nil {
		return err
	}
	var fresh bool
	if err = db.GetContext(ctx, &fresh, "SELECT NOT EXISTS(SELECT FROM users)"); err != nil {
		return err
	}
	if fresh {
		if err = seedCatalog(ctx, db, seed); err != nil {
			return err
		}
		if _, err = db.ExecContext(ctx, "INSERT INTO platform_roles(user_id,role) VALUES(4,'platform_admin')"); err != nil {
			return err
		}
	}
	var hash string
	if err = db.GetContext(ctx, &hash, "SELECT password_hash FROM users WHERE id=6 AND username='qa02_buyer_01'"); err != nil {
		return err
	}
	if ok, _, err = security.NewPasswords(1).Verify(ctx, credential(seed, "qa02_buyer_01"), hash); err != nil || !ok {
		return fmt.Errorf("unexpected provider fixture")
	}
	var id int64
	if err = db.GetContext(ctx, &id, `SELECT coalesce(max(id),0) FROM orders WHERE status='paid' OR cancel_before>clock_timestamp() OR EXISTS(SELECT FROM payment_attempts WHERE order_id=orders.id AND status<>'canceled')`); err != nil {
		return err
	}
	if id == 0 {
		cart := usecase.NewShopping(pg.NewShopping(db))
		for _, variant := range []int64{1, 16, 31} {
			if _, err = cart.ChangeCart(ctx, 6, variant, 1, true); err != nil {
				return err
			}
		}
		repo := pg.NewSandboxOrders(db)
		orders := usecase.NewOrders(repo)
		orders.ConfigureCommerce([]byte(security.Random()))
		order, err := orders.CheckoutWithDelivery(ctx, 6, &entities.Delivery{City: "Тестоград", NoStreet: true, House: "1", PostalCode: "000000", Recipient: "Покупатель QA02", Phone: "+70000000000"})
		if err != nil {
			return err
		}
		id = order.ID()
	}
	if err = db.GetContext(ctx, &ok, `SELECT user_id=6 AND payment_sandbox AND total_kopecks=3000000
 AND (SELECT count(*) FROM brand_orders WHERE order_id=$1)=3
 AND (SELECT count(*)=3 AND bool_and(quantity=1 AND unit_price_kopecks=500000*brand_id AND discount_kopecks=0) FROM order_items WHERE order_id=$1)
 FROM orders WHERE id=$1`, id); err != nil || !ok {
		return fmt.Errorf("unexpected provider order")
	}
	fmt.Printf("Sandbox order #%d | 3 brands | 3000000 RUB kopecks | checkout only, verify payment separately\n", id)
	return nil
}
