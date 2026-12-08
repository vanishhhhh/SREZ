package handler

import (
	"bytes"
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"srez/internal/devseed"
	"srez/internal/security"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresGiftReservationHTTP(t *testing.T) {
	h, db := newPVMHTTP(t)
	links, _ := security.NewWishlistLinks(bytes.Repeat([]byte{7}, 32))
	h.SetWishlists(usecase.NewWishlists(postgresql.NewWishlists(db), links))
	owner, _ := pvmAccount(t, h, "gift_owner")
	holder, _ := pvmAccount(t, h, "gift_holder")
	other, _ := pvmAccount(t, h, "gift_observer")
	guest := pvmHTTPClient{t: t, h: h}
	call := func(client pvmHTTPClient, method, path, body string, status int) *httptest.ResponseRecorder {
		return wishlistCall(t, client, method, path, body, status)
	}
	ctx := context.Background()
	if err := devseed.Apply(ctx, db); err != nil {
		t.Fatal(err)
	}
	products := pvmDecode[[]productCardResponse](t, owner.call("GET", "/products", "", 200))
	p := products[0]
	product, err := postgresql.NewProducts(db).GetPublic(ctx, p.ID)
	if err != nil || len(product.Publication.Variants) == 0 {
		t.Fatalf("public variant fixture: %v", err)
	}
	variant := product.Publication.Variants[0].ID()
	var stock int64
	if err := db.Get(&stock, `SELECT stock FROM product_variants WHERE id=$1`, variant); err != nil {
		t.Fatal(err)
	}
	setup := func() (string, string, int64) {
		list := pvmDecode[wishlistResponse](t, call(owner, "POST", "/wishlists", `{"title":"Подарки"}`, 201))
		path := fmt.Sprintf("/wishlists/%d", list.ID)
		list = pvmDecode[wishlistResponse](t, call(owner, "POST", path+"/items",
			fmt.Sprintf(`{"product_id":%d,"product_variant_id":%d}`, p.ID, variant), 201))
		item := list.Items[0].ID
		list = pvmDecode[wishlistResponse](t, call(owner, "POST", path+"/share", `{}`, 200))
		return path, "/wishlists/shared/" + strings.TrimPrefix(*list.SharePath, "/w/"), item
	}
	editPath, shared, item := setup()
	_, foreign, foreignItem := setup()
	reservationPath := func(path string, id int64) string {
		return fmt.Sprintf("%s/items/%d/reservation", path, id)
	}
	reservation := reservationPath(shared, item)
	selection := fmt.Sprintf(`{"product_variant_id":%d}`, variant)
	before := call(owner, "GET", shared, "", 200).Body.String()
	ownerBefore := call(owner, "GET", editPath, "", 200).Body.String()
	assertState := func(client pvmHTTPClient, want string) {
		t.Helper()
		w := call(client, "GET", shared, "", 200)
		result := pvmDecode[struct {
			Items []wishlistItemResponse `json:"items"`
		}](t, w)
		if len(result.Items) != 1 || result.Items[0].Reservation != want {
			t.Fatalf("wanted reservation state %q", want)
		}
		for _, private := range []string{"@example.com", "gift_holder", "reserved_by", "owner_user_id"} {
			if strings.Contains(w.Body.String(), private) {
				t.Fatalf("private data leaked: %s", private)
			}
		}
	}
	assertState(guest, "available")
	call(guest, "PUT", reservation, selection, 401)
	call(pvmHTTPClient{t: t, h: h, token: "invalid"}, "GET", shared, "", 401)
	call(owner, "PUT", reservation, selection, 404)
	call(holder, "PUT", reservationPath(shared, foreignItem), selection, 404)
	call(holder, "PUT", reservationPath(foreign, item), selection, 404)
	call(holder, "PUT", reservation, `{"reserved_by":1}`, 400)
	call(holder, "PUT", reservation, selection, 204)
	call(holder, "PUT", reservation, selection, 204)
	call(other, "PUT", reservation, selection, 409)
	call(other, "DELETE", reservation, "", 404)
	call(owner, "DELETE", reservation, "", 404)
	assertState(holder, "mine")
	assertState(other, "reserved")
	assertState(guest, "reserved")
	if strings.Contains(before, "\"reservation\"") || call(owner, "GET", shared, "", 200).Body.String() != before ||
		call(owner, "GET", editPath, "", 200).Body.String() != ownerBefore {
		t.Fatal("owner response disclosed booking")
	}
	var remaining int64
	if err := db.Get(&remaining, `SELECT stock FROM product_variants WHERE id=$1`, variant); err != nil || stock != remaining {
		t.Fatalf("reservation altered stock: %v", err)
	}
	call(holder, "DELETE", reservation, "", 204)
	assertState(other, "available")
	call(other, "PUT", reservation, selection, 204)

	// A replacement link invalidates the first link and its bookings.
	rotated := pvmDecode[wishlistResponse](t, call(owner, "POST", editPath+"/share", `{}`, 200))
	call(other, "DELETE", reservation, "", 404)
	shared = "/wishlists/shared/" + strings.TrimPrefix(*rotated.SharePath, "/w/")
	reservation = reservationPath(shared, item)
	assertState(guest, "available")
	call(other, "PUT", reservation, selection, 204)
	call(owner, "PATCH", fmt.Sprintf("%s/items/%d", editPath, item), fmt.Sprintf(`{"product_variant_id":%d}`, variant), 200)
	assertState(other, "mine")
	call(owner, "PATCH", fmt.Sprintf("%s/items/%d", editPath, item), `{"product_variant_id":null}`, 200)
	assertState(guest, "available")
	call(other, "PUT", reservation, selection, 409)
	selection = `{"product_variant_id":null}`
	call(other, "PUT", reservation, selection, 204)
	call(owner, "DELETE", fmt.Sprintf("%s/items/%d", editPath, item), "", 200)
	call(other, "DELETE", reservation, "", 404)

	foreignReservation := reservationPath(foreign, foreignItem)
	call(holder, "PUT", foreignReservation, fmt.Sprintf(`{"product_variant_id":%d}`, variant), 204)
	if _, err := db.Exec(`DELETE FROM product_variants WHERE id=$1`, variant); err != nil {
		t.Fatal(err)
	}
	call(holder, "DELETE", foreignReservation, "", 404)
	call(holder, "PUT", foreignReservation, selection, 204)
	if _, err := db.Exec(`UPDATE products SET status='hidden' WHERE id=$1`, p.ID); err != nil {
		t.Fatal(err)
	}
	call(holder, "DELETE", foreignReservation, "", 204)
}

func TestPostgresGiftReservationConcurrency(t *testing.T) {
	h, db := newPVMHTTP(t)
	db.SetMaxOpenConns(8)
	links, _ := security.NewWishlistLinks(bytes.Repeat([]byte{8}, 32))
	h.SetWishlists(usecase.NewWishlists(postgresql.NewWishlists(db), links))
	owner, _ := pvmAccount(t, h, "race_gift_owner")
	first, _ := pvmAccount(t, h, "race_gift_first")
	second, _ := pvmAccount(t, h, "race_gift_second")
	if err := devseed.Apply(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	products := pvmDecode[[]productCardResponse](t, owner.call("GET", "/products", "", 200))
	setup := func() (string, string, int64) {
		list := pvmDecode[wishlistResponse](t, wishlistCall(t, owner, "POST", "/wishlists", `{"title":"Гонка"}`, 201))
		path := fmt.Sprintf("/wishlists/%d", list.ID)
		list = pvmDecode[wishlistResponse](t, wishlistCall(t, owner, "POST", path+"/items", fmt.Sprintf(`{"product_id":%d}`, products[0].ID), 201))
		item := list.Items[0].ID
		list = pvmDecode[wishlistResponse](t, wishlistCall(t, owner, "POST", path+"/share", `{}`, 200))
		return path, fmt.Sprintf("/wishlists/shared/%s/items/%d/reservation", strings.TrimPrefix(*list.SharePath, "/w/"), item), item
	}
	request := func(client pvmHTTPClient, method, path string) int {
		var body string
		if method == "PUT" {
			body = `{"product_variant_id":null}`
		}
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+client.token)
		w := httptest.NewRecorder()
		h.router.ServeHTTP(w, req)
		return w.Code
	}
	race := func(a, b func() int) (int, int) {
		start := make(chan struct{})
		left, right := make(chan int, 1), make(chan int, 1)
		go func() { <-start; left <- a() }()
		go func() { <-start; right <- b() }()
		close(start)
		return <-left, <-right
	}
	count := func(item int64, want int) {
		t.Helper()
		var actual int
		if err := db.Get(&actual, `SELECT count(*) FROM wishlist_gift_reservations WHERE item_id=$1`, item); err != nil || actual != want {
			t.Fatalf("booking rows=%d, want %d: %v", actual, want, err)
		}
	}
	t.Run("two visitors reserve", func(t *testing.T) {
		_, reservation, item := setup()
		a, b := race(func() int { return request(first, "PUT", reservation) }, func() int { return request(second, "PUT", reservation) })
		if (a != 204 || b != 409) && (a != 409 || b != 204) {
			t.Fatalf("reserve race status %d, %d", a, b)
		}
		count(item, 1)
	})
	for _, operation := range []string{"revoke", "remove"} {
		t.Run(operation+" during reserve", func(t *testing.T) {
			path, reservation, item := setup()
			target := path + "/share"
			if operation == "remove" {
				target = fmt.Sprintf("%s/items/%d", path, item)
			}
			a, b := race(func() int { return request(first, "PUT", reservation) }, func() int { return request(owner, "DELETE", target) })
			if (a != 204 && a != 404) || b != 200 {
				t.Fatalf("cleanup race status %d, %d", a, b)
			}
			count(item, 0)
			wishlistCall(t, first, "PUT", reservation, `{"product_variant_id":null}`, 404)
		})
	}
}
