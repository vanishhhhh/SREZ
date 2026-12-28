package postgresql_test

import (
	"fmt"
	"strings"
	"testing"

	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresCanonicalWorkspaceUpgradeFromMain(t *testing.T) {
	for _, demo := range []bool{false, true} {
		t.Run(fmt.Sprintf("demo=%v", demo), func(t *testing.T) {
			db := testDB(t)
			applyMigrationPrefix(t, db, "023_")
			if count(t, db, "schema_migrations") != 24 {
				t.Fatal("fixture is not the canonical main prefix")
			}
			seed(t, db)
			users := usecase.NewUsers(postgresql.NewUsers(db))
			u := managedUser(t, users, "canonical_owner")
			staff := managedUser(t, users, "canonical_buyer")
			var item struct {
				ID      int64
				Brand   int64
				Product int64
			}
			pvmCheck(t, db.Get(&item, `SELECT v.id,p.brand_id AS brand,p.id AS product
 FROM product_variants v JOIN product_colors c ON c.id=v.product_color_id JOIN products p ON p.id=c.product_id ORDER BY v.id LIMIT 1`))
			exec(t, db, `INSERT INTO brand_memberships(user_id,brand_id,role,status,joined_at,created_at,updated_at)
 VALUES($1,$2,'owner','active',now(),now(),now()),($3,$2,'editor','active',now(),now(),now())`, u, item.Brand, staff)
			exec(t, db, `UPDATE users SET agreement_version='synthetic-main', agreement_accepted_at=now() WHERE id=$1`, staff)
			exec(t, db, `UPDATE deployment_mode SET demo=$1 WHERE singleton`, demo)
			var order int64
			pvmCheck(t, db.Get(&order, `WITH ts AS (SELECT clock_timestamp() AS t)
 INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before,payment_sandbox,paid_at)
 SELECT $1,CASE WHEN $2 THEN 'paid' ELSE 'unpaid' END,10000,t,t+interval '15 minutes',$2,
 CASE WHEN $2 THEN t+interval '1 second' END FROM ts RETURNING id`, staff, demo))
			exec(t, db, `INSERT INTO order_items(order_id,product_variant_id,product_id,brand_id,product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 VALUES($1,$2,$3,$4,'Main fixture','black','M',1,10000,10000)`, order, item.ID, item.Product, item.Brand)
			if demo {
				exec(t, db, `INSERT INTO payment_attempts(id,order_id,status,amount_kopecks,provider_id,return_url)
VALUES(repeat('e',32),$1,'succeeded',10000,'legacy-capture','https://qa.example.test')`, order)
			}
			exec(t, db, `INSERT INTO product_reviews(product_id,user_id,rating,body) VALUES($1,$2,4,'A review carried forward')`, item.Product, staff)
			exec(t, db, `WITH l AS (INSERT INTO wishlists(owner_user_id,title) VALUES($1,'Main wishlist') RETURNING id),
 i AS (INSERT INTO wishlist_items(wishlist_id,product_id,product_variant_id,position) SELECT id,$2,$3,0 FROM l RETURNING id)
 INSERT INTO wishlist_gift_reservations(item_id,reserved_by) SELECT id,$4 FROM i`, staff, item.Product, item.ID, u)
			var media int64
			pvmCheck(t, db.Get(&media, `WITH a AS (
 INSERT INTO media_assets(initiated_by,purpose,target_user_id,bucket,object_key,state,confirmed_at,mime,size_bytes)
 VALUES($1,'user_avatar',$1,'srez-media','assets/canonical-fixture','ready',now(),'image/png',100) RETURNING id
 ) UPDATE users SET avatar_media_id=a.id FROM a WHERE users.id=$1 RETURNING a.id`, staff))
			dumpSQL := `SELECT jsonb_build_object(
 'users',(SELECT jsonb_agg(jsonb_build_array(id,agreement_version,agreement_accepted_at,avatar_media_id) ORDER BY id) FROM users),
 'products',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM products p),
 'orders',(SELECT jsonb_agg(to_jsonb(o)-'promo_discount_kopecks' ORDER BY id) FROM orders o),
 'order_items',(SELECT jsonb_agg(to_jsonb(i)-'discount_kopecks'-'snapshot_media_id' ORDER BY id) FROM order_items i),
 'reviews',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM product_reviews r),
 'gift',(SELECT jsonb_agg(to_jsonb(g) ORDER BY item_id) FROM wishlist_gift_reservations g),
 'media',(SELECT to_jsonb(m) FROM media_assets m WHERE m.id=$1),
 'payment',(SELECT jsonb_agg(jsonb_build_array(id,order_id,status,provider_id) ORDER BY id) FROM payment_attempts)
 )::text`
			var before, after string
			// Include the expected R2 backfill in the pre-upgrade snapshot. The
			// post-upgrade snapshot still compares every actual column.
			expectedSQL := strings.Replace(dumpSQL, "to_jsonb(p)", "to_jsonb(p)||jsonb_build_object('first_published_at',p.created_at,'catalog_words',CASE WHEN p.category='tshirt' THEN 3 ELSE 4 END,'catalog_material',true)", 1)
			expectedSQL = strings.Replace(expectedSQL, "to_jsonb(m)", "to_jsonb(m)||jsonb_build_object('image_digest',NULL)", 1)
			pvmCheck(t, db.Get(&before, expectedSQL, media))
			migrate(t, db)
			migrate(t, db)
			assertCurrentMigrationJournal(t, db)
			pvmCheck(t, db.Get(&after, dumpSQL, media))
			var discounts int64
			pvmCheck(t, db.Get(&discounts, `SELECT
			   (SELECT promo_discount_kopecks FROM orders WHERE id=$1) +
			   (SELECT SUM(discount_kopecks) FROM order_items WHERE order_id=$1)`, order))
			var legacyMedia int
			pvmCheck(t, db.Get(&legacyMedia, "SELECT count(*) FROM order_items WHERE order_id=$1 AND snapshot_media_id IS NOT NULL", order))
			if legacyMedia != 0 {
				t.Fatal("historical lines acquired a media reference", legacyMedia)
			}
			if discounts != 0 {
				t.Fatal("historical order received a discount", discounts)
			}
			if before != after {
				t.Fatal("canonical upgrade changed preserved domain records")
			}
			m := usecase.NewManagement(postgresql.NewManagement(db))
			rows, _, err := m.BrandOrders(t.Context(), u, item.Brand, usecase.BrandOrderQuery{Limit: 10})
			pvmCheck(t, err)
			if len(rows) != 1 || rows[0].Total != 10000 || rows[0].Sandbox != demo {
				t.Fatalf("invalid backfill or demo marker: %+v", rows)
			}
			if demo && rows[0].PaymentState != "manual_review" {
				t.Fatal("migration fabricated evidence for historical capture")
			}
			var grants int
			pvmCheck(t, db.Get(&grants, "SELECT count(*) FROM brand_membership_grants WHERE brand_id=$1 AND user_id=$2 AND grant_name='editor'", item.Brand, staff))
			if grants != 1 {
				t.Fatal("editor grant not preserved")
			}
		})
	}
}
