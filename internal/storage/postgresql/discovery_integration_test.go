package postgresql_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestDiscoveryIsolationAndCommit(t *testing.T) {
	f := newPVMFixture(t, true)
	d := postgresql.NewDiscovery(f.db, true)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); d.Run(ctx) }()
	defer func() { cancel(); <-done }()
	e := usecase.DiscoveryEvent{ID: fmt.Sprintf("%032x", 1), Version: 1, Type: "product_click", Product: f.product, At: time.Now().UnixMilli(), Source: "catalog", Position: 1, Sort: "recommended", Request: fmt.Sprintf("%032x", 2)}
	submit := func(ev usecase.DiscoveryEvent) error {
		return usecase.RecordDiscovery(ctx, d, f.owner, "", []usecase.DiscoveryEvent{ev})
	}
	results := make(chan error, 8)
	for range 8 {
		go func(ev usecase.DiscoveryEvent) { results <- submit(ev) }(e)
	}
	for range 8 {
		pvmCheck(t, <-results)
	}
	e.ID = fmt.Sprintf("%032x", 3)
	pvmCheck(t, submit(e))
	e.ID = fmt.Sprintf("%032x", 4)
	e.Product += 999999
	pvmCheck(t, submit(e))
	e.Product = f.product
	exec(t, f.db, "UPDATE brands SET status='suspended' WHERE id=$1", f.brand)
	e.Request = e.ID
	pvmCheck(t, submit(e))
	exec(t, f.db, "UPDATE brands SET status='active' WHERE id=$1", f.brand)
	if count(t, f.db, "discovery_events") != 1 {
		t.Fatal("replay or nonpublic item accepted")
	}
	if _, err := f.db.Exec("UPDATE discovery_events SET source='search'"); err == nil {
		t.Fatal("mutable")
	}
	repo := postgresql.NewShopping(f.db).WithDiscovery(d)
	abort := errors.New("rollback")
	if err := repo.WithinCart(ctx, f.owner, func(tx usecase.CartTx) error {
		if _, err := tx.LockVariant(ctx, f.variant); err != nil {
			return err
		}
		if err := tx.Add(ctx, f.variant, 1); err != nil {
			return err
		}
		return abort
	}); !errors.Is(err, abort) {
		t.Fatal(err)
	}
	shop := usecase.NewShopping(repo)
	for range 2 {
		pvmCheck(t, shop.AddFavorite(ctx, f.owner, f.product))
	}
	for range 2 {
		pvmCheck(t, shop.RemoveFavorite(ctx, f.owner, f.product))
	}
	cart, err := shop.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	pvmCheck(t, shop.RemoveCartItem(ctx, f.owner, cart.Items[0].ID))
	end := time.Now().Add(4 * time.Second)
	for count(t, f.db, "discovery_events") < 5 && time.Now().Before(end) {
		time.Sleep(10 * time.Millisecond)
	}
	var n int
	pvmCheck(t, f.db.Get(&n, `SELECT count(DISTINCT event_type) FROM discovery_events WHERE trust='server' AND user_id=$1 AND product_id=$2 AND environment='non_live'`, f.owner, f.product))
	if n != 4 || count(t, f.db, "discovery_events") != 5 {
		t.Fatal("wrong committed events", n)
	}
	exec(t, f.db, "DROP TABLE discovery_events")
	pvmCheck(t, shop.AddFavorite(ctx, f.owner, f.product))
	if count(t, f.db, "favorites") != 1 {
		t.Fatal("analytics affected purchase path")
	}
}

func TestDiscoveryErasureAndRetention(t *testing.T) {
	f := newPVMFixture(t, true)
	uid := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "discovery_guest_test")
	exec(t, f.db, `INSERT INTO discovery_events(event_type,occurred_at,product_id,user_id,source,trust,environment)
 VALUES('cart_added',now(),$1,$2,'shopping','server','non_live')`, f.product, uid)
	exec(t, f.db, "DELETE FROM users WHERE id=$1", uid)
	if count(t, f.db, "discovery_events") != 0 {
		t.Fatal("account history retained")
	}
	exec(t, f.db, `INSERT INTO discovery_events(event_type,occurred_at,server_received_at,product_id,guest_id,source,trust,environment)
 SELECT 'product_view',now(),now()-CASE WHEN i=1 THEN interval '1 day' ELSE interval '91 days' END,
 $1,gen_random_uuid(),'direct','client','non_live' FROM generate_series(1,2002)i`, f.product)
	d := postgresql.NewDiscovery(f.db, true)
	for _, want := range []int{2, 1, 1} {
		pvmCheck(t, d.Prune(t.Context()))
		if count(t, f.db, "discovery_events") != want {
			t.Fatal("wrong retention batch", want)
		}
	}
}

func TestDiscoveryMigration(t *testing.T) {
	const file = "060_discovery_events.sql"
	sql, err := os.ReadFile(migrationsDir + "/" + file)
	pvmCheck(t, err)
	want := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.ReplaceAll(string(sql), "\r\n", "\n"))))
	starts := []string{"clean", "055", "059", "060"}
	// The independent integration build may include the Platform Admin pair.
	if _, err := os.Stat(migrationsDir + "/057_payment_origin.sql"); err == nil {
		starts = append(starts, "057")
	} else if !os.IsNotExist(err) {
		t.Fatal(err)
	}
	for _, start := range starts {
		t.Run(start, func(t *testing.T) {
			db := testDB(t)
			if start != "clean" {
				next := map[string]string{"055": "056_", "057": "058_", "059": "060_", "060": "061_"}[start]
				applyMigrationPrefix(t, db, next)
				var latest string
				pvmCheck(t, db.Get(&latest, "SELECT max(version) FROM schema_migrations"))
				if !strings.HasPrefix(latest, start+"_") {
					t.Fatal(latest)
				}
				seed(t, db)
			} else {
				migrate(t, db)
				seed(t, db)
			}
			const snapshot = `SELECT jsonb_agg(jsonb_build_array(p.id,p.name,p.description,p.price_kopecks,p.status,b.id,b.name,b.status) ORDER BY p.id)::text FROM products p JOIN brands b ON b.id=p.brand_id`
			const insert = `INSERT INTO discovery_events(event_type,occurred_at,product_id,guest_id,source,trust,environment)
 SELECT 'product_view',now(),min(id),gen_random_uuid(),'direct','client','non_live' FROM products`
			expectedEvents := 0
			if start == "060" {
				exec(t, db, insert)
				expectedEvents = 1
			}
			var before, after, checksum string
			pvmCheck(t, db.Get(&before, snapshot))
			migrate(t, db)
			assertCurrentMigrationJournal(t, db)
			pvmCheck(t, db.Get(&checksum, "SELECT checksum FROM schema_migrations WHERE version=$1", file))
			if checksum != want || count(t, db, "discovery_events") != expectedEvents {
				t.Fatal("unexpected checksum or history")
			}
			exec(t, db, insert)
			migrate(t, db)
			pvmCheck(t, db.Get(&after, snapshot))
			if before != after || count(t, db, "discovery_events") != expectedEvents+1 {
				t.Fatal("migration changed existing data")
			}
		})
	}
}

func TestDiscoveryShutdownDrainsCommittedActions(t *testing.T) {
	f := newPVMFixture(t, true)
	d := postgresql.NewDiscovery(f.db, true)
	shop := postgresql.NewShopping(f.db).WithDiscovery(d)
	pvmCheck(t, shop.AddFavorite(t.Context(), f.owner, f.product))
	pvmCheck(t, shop.RemoveFavorite(t.Context(), f.owner, f.product))
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	done := make(chan struct{})
	go func() { defer close(done); d.Run(ctx) }()
	select {
	case <-done:
	case <-time.After(4 * time.Second):
		t.Fatal("writer failed to stop")
	}
	if count(t, f.db, "discovery_events") != 2 {
		t.Fatal("committed actions lost on shutdown")
	}
}

func TestDiscoveryActorReplayAndRetention(t *testing.T) {
	f := newPVMFixture(t, true)
	d := postgresql.NewDiscovery(f.db, true)
	e := usecase.DiscoveryEvent{ID: fmt.Sprintf("%032x", 1), Request: fmt.Sprintf("%032x", 2), Version: 1, Type: "product_view", Source: "direct", Product: f.product, At: time.Now().UnixMilli()}
	for _, guest := range []string{fmt.Sprintf("%032x", 3), fmt.Sprintf("%032x", 4), ""} {
		var user int64
		if guest == "" {
			user = f.owner
		}
		for i := range 2 {
			e.Request = fmt.Sprintf("%032x", i+5)
			pvmCheck(t, usecase.RecordDiscovery(t.Context(), d, user, guest, []usecase.DiscoveryEvent{e}))
		}
	}
	if count(t, f.db, "discovery_events") != 3 {
		t.Fatal("event_id must deduplicate only within actor")
	}
	exec(t, f.db, `INSERT INTO discovery_events(event_id,event_type,occurred_at,server_received_at,product_id,guest_id,source,trust,environment)
 SELECT event_id,'product_view',now(),now()-interval '91 days',product_id,gen_random_uuid(),'direct','client','non_live' FROM discovery_events LIMIT 1`)
	pvmCheck(t, d.Prune(t.Context()))
	if count(t, f.db, "discovery_events") != 3 {
		t.Fatal("pruning crossed actor boundary")
	}
}

func TestDiscoveryDisabledShoppingAndRetention(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	exec(t, f.db, `INSERT INTO discovery_events(event_type,occurred_at,server_received_at,product_id,user_id,source,trust,environment)
 SELECT 'cart_added',now(),now()-age,$1,$2,'shopping','server','non_live' FROM unnest(ARRAY[interval '1 day',interval '91 days']) age`, f.product, f.owner)
	shop := usecase.NewShopping(postgresql.NewShopping(f.db))
	pvmCheck(t, shop.AddFavorite(ctx, f.owner, f.product))
	pvmCheck(t, shop.RemoveFavorite(ctx, f.owner, f.product))
	cart, err := shop.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	pvmCheck(t, shop.RemoveCartItem(ctx, f.owner, cart.Items[0].ID))
	if count(t, f.db, "discovery_events") != 2 {
		t.Fatal("disabled collection modified history")
	}
	d := postgresql.NewDiscovery(f.db, true)
	pvmCheck(t, d.Prune(ctx))
	if count(t, f.db, "discovery_events") != 1 {
		t.Fatal("retention must continue without producers")
	}
}
