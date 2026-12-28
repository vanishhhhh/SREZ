package postgresql_test

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"testing"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresPersonalStatistics(t *testing.T) {
	f := inventorySandboxFixture(t)
	ctx := postgresql.SyntheticFulfillmentTestContext(t.Context())
	enableSyntheticInventory(t, f, f.variant)
	order, bo := checkoutFulfillment(t, f, f.variant)
	users := postgresql.NewUsers(f.db)
	check := func(id, want int64) {
		t.Helper()
		got, err := users.Statistics(ctx, id)
		pvmCheck(t, err)
		if got.Purchases != want || got.Days < 0 || got.JoinedAt.IsZero() {
			t.Fatal(got)
		}
	}
	check(f.owner, 0)
	approveSyntheticPayment(t, f, order)
	packSynthetic(t, ctx, f, bo)
	applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 3, 4, entities.FulfillmentHandover))
	check(f.owner, 0)
	applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 4, 5, entities.FulfillmentDeliver))
	check(f.owner, 1)
	check(managedUser(t, usecase.NewUsers(users), "other_buyer"), 0)
	applyFulfillment(t, ctx, f, f.owner, fulfillmentCommand(f, bo, 5, 6, entities.FulfillmentReceiveReturn))
	check(f.owner, 0)
}

func TestPersonalImageLifecycle(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	media := usecase.NewMedia(postgresql.NewMedia(f.db), dropObjects{}, "srez-media", f.m)
	var buf bytes.Buffer
	pvmCheck(t, png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 20, 20))))
	upload := func() string {
		t.Helper()
		req := usecase.MediaRequest{Purpose: "product_image", ProductID: f.product, ColorID: f.color, ImageID: &f.image, ContentType: "image/png", SizeBytes: int64(buf.Len())}
		u, err := media.Create(ctx, f.owner, req)
		pvmCheck(t, err)
		u, err = media.Upload(ctx, f.owner, u.ID, req.ContentType, req.SizeBytes, bytes.NewReader(buf.Bytes()))
		pvmCheck(t, err)
		return fmt.Sprintf("/media/assets/%d/content", u.AssetID)
	}
	first := upload()
	buyer := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "profile_reader")
	pvmCheck(t, postgresql.NewShopping(f.db).AddFavorite(ctx, buyer, f.product))
	pvmCheck(t, postgresql.NewBrands(f.db).SetFollow(ctx, buyer, f.brand, true, nil))
	stats, err := postgresql.NewUsers(f.db).Statistics(ctx, buyer)
	pvmCheck(t, err)
	owner, err := postgresql.NewUsers(f.db).Statistics(ctx, f.owner)
	pvmCheck(t, err)
	if stats.Favorites != 1 || stats.Subscriptions != 1 || owner.Favorites != 0 || owner.Subscriptions != 0 {
		t.Fatal("cross-account counters", stats, owner)
	}

	lists := postgresql.NewWishlists(f.db)
	id, err := lists.Create(ctx, f.owner, "Collection", "")
	pvmCheck(t, err)
	pvmCheck(t, lists.AddItem(ctx, f.owner, id, f.product, nil))
	_, err = usecase.NewShopping(postgresql.NewShopping(f.db)).ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	orders := usecase.NewOrders(postgresql.NewOrders(f.db))
	order, err := orders.Checkout(ctx, f.owner)
	pvmCheck(t, err)
	check := func(image, preview string) {
		t.Helper()
		rows, err := orders.List(ctx, f.owner)
		pvmCheck(t, err)
		detail, err := orders.Get(ctx, f.owner, order.ID())
		pvmCheck(t, err)
		if len(rows) != 1 || rows[0].Lines()[0].ImageURL != image || detail.Lines()[0].ImageURL != image {
			t.Fatal("incorrect snapshot projection", rows)
		}
		cards, err := lists.List(ctx, f.owner)
		pvmCheck(t, err)
		if len(cards) != 1 || len(cards[0].PreviewURLs) != 1 || cards[0].PreviewURLs[0] != preview {
			t.Fatal("incorrect collection preview")
		}
	}
	check(first, first)
	_, err = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "hide")
	pvmCheck(t, err)
	hidden, err := orders.Get(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	cards, err := lists.List(ctx, f.owner)
	pvmCheck(t, err)
	if hidden.Lines()[0].ImageURL != "" || len(cards) != 1 || len(cards[0].PreviewURLs) != 0 {
		t.Fatal("hidden product exposed")
	}
	_, err = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "publish")
	pvmCheck(t, err)
	check(first, first)
	check("", upload())
	var matching int
	pvmCheck(t, f.db.Get(&matching, `SELECT count(*) FROM (
 SELECT image_digest FROM media_assets WHERE product_id=$1 AND purpose='product_image'
 AND image_digest IS NOT NULL GROUP BY image_digest HAVING count(*)>=2) matches`, f.product))
	if matching != 1 {
		t.Fatal("identical normalized uploads must share a fingerprint")
	}
}
