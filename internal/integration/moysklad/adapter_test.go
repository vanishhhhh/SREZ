package moysklad

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"srez/internal/integration"
)

const (
	token  = "00000000-0000-0000-0000-00000000f170"
	acctA  = "00000000-0000-0000-0000-000000000001"
	acctB  = "00000000-0000-0000-0000-000000000002"
	storeA = "00000000-0000-0000-0000-000000000011"
	storeB = "00000000-0000-0000-0000-000000000012"
	priceA = "00000000-0000-0000-0000-000000000021"
	rubles = "00000000-0000-0000-0000-000000000031"
	dollar = "00000000-0000-0000-0000-000000000032"
	shirt  = "00000000-0000-0000-0000-000000000041"
	scarf  = "00000000-0000-0000-0000-000000000042"
	capID  = "00000000-0000-0000-0000-000000000043"
	small  = "00000000-0000-0000-0000-000000000051"
	large  = "00000000-0000-0000-0000-000000000052"
	sizeID = "00000000-0000-0000-0000-000000000061"
)

func testAdapter(t *testing.T, tls bool, endpoint http.HandlerFunc) *Adapter {
	t.Helper()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("unexpected method or authorization")
		}
		w.Header().Set("Content-Type", "application/json")
		endpoint(w, r)
	})
	var server *httptest.Server
	if tls {
		server = httptest.NewTLSServer(handler)
	} else {
		server = httptest.NewServer(handler)
	}
	t.Cleanup(server.Close)
	origin, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return &Adapter{
		origin: *origin, http: newHTTPClient(server.Client().Transport),
		inflight: make(chan struct{}, 1), catalog: make(chan struct{}, 1), pageSize: 1,
	}
}

func testConfig() integration.ConnectionConfig {
	return integration.ConnectionConfig{
		ExpectedAccount: acctA, Stores: []integration.ExternalID{storeA, storeB},
		PriceType: priceA, CurrencyID: rubles,
	}
}

func respond(w http.ResponseWriter, value any) {
	_ = json.NewEncoder(w).Encode(value)
}

func connectionResponse(w http.ResponseWriter, r *http.Request, secondAccount string) bool {
	switch r.URL.Path {
	case basePath + storesPath + storeA, basePath + storesPath + storeB:
		id := strings.TrimPrefix(r.URL.Path, basePath+storesPath)
		account := acctA
		if id == storeB {
			account = secondAccount
		}
		respond(w, map[string]any{"id": id, "accountId": account, "name": "Основной склад", "archived": false})
	case basePath + priceTypesPath:
		respond(w, []map[string]string{{"id": priceA, "name": "Retail"}})
	case basePath + currencyPath + rubles:
		respond(w, map[string]string{"id": rubles, "isoCode": "RUB"})
	default:
		return false
	}
	return true
}

func catalogPage(w http.ResponseWriter, offset, limit, total int, rows ...map[string]any) {
	if rows == nil {
		rows = []map[string]any{}
	}
	respond(w, map[string]any{
		"meta": map[string]any{
			"offset": offset, "limit": limit, "size": total,
			"nextHref": "https://unused.example/never-follow",
		},
		"rows": rows,
	})
}

func referenceJSON(path, id, kind string) map[string]any {
	return map[string]any{"meta": map[string]string{"href": "https://" + host + basePath + path + id, "type": kind}}
}

func priceJSON(value, currency string) []map[string]any {
	return []map[string]any{{
		"priceType": map[string]string{"id": priceA},
		"currency":  referenceJSON(currencyPath, currency, "currency"),
		"value":     json.Number(value),
	}}
}

func productJSON(id string, archived bool) map[string]any {
	return map[string]any{
		"id": id, "accountId": acctA, "archived": archived, "name": "Garment",
		"article": "shared-sku", "updated": "2026-11-26 14:15:16.123",
		"description": "Cotton knit",
	}
}

func variantJSON(id, size, price string) map[string]any {
	row := productJSON(id, false)
	row["product"] = referenceJSON(productsPath+"/", shirt, "product")
	row["characteristics"] = []map[string]string{{"id": sizeID, "name": "Size", "value": size}}
	row["salePrices"] = priceJSON(price, rubles)
	return row
}

func requireCode(t *testing.T, err error, code integration.ErrorCode) *integration.Error {
	t.Helper()
	var typed *integration.Error
	if !errors.As(err, &typed) || typed.Code != code {
		t.Fatalf("error = %v, want %s", err, code)
	}
	if errors.Unwrap(err) != nil || strings.Contains(fmt.Sprintf("%+v %#v", err, err), token) {
		t.Fatal("unsafe integration error")
	}
	return typed
}

func TestReadCatalog(t *testing.T) {
	a := testAdapter(t, true, func(w http.ResponseWriter, r *http.Request) {
		if connectionResponse(w, r, acctA) {
			return
		}
		query := r.URL.Query()
		offset, _ := strconv.Atoi(query.Get("offset"))
		switch r.URL.Path {
		case basePath + productsPath:
			if query.Get("filter") == "archived=true" {
				row := productJSON(capID, true)
				row["salePrices"] = priceJSON("19.75", dollar)
				catalogPage(w, offset, 1, 1, row)
				return
			}
			if offset == 0 {
				row := productJSON(shirt, false)
				row["salePrices"] = priceJSON("9007199254740993", rubles)
				catalogPage(w, offset, 1, 2, row)
				return
			}
			catalogPage(w, offset, 1, 2, productJSON(scarf, false))
		case basePath + variantsPath:
			if query.Get("filter") == "archived=true" {
				catalogPage(w, offset, 1, 0)
				return
			}
			if offset == 0 {
				catalogPage(w, offset, 1, 2, variantJSON(small, "S", "0"))
				return
			}
			catalogPage(w, offset, 1, 2, variantJSON(large, "L", "9007199254740993"))
		case basePath + stockPath:
			filter := query.Get("filter")
			if !strings.HasSuffix(filter, ";storeId="+storeA+","+storeB) ||
				!strings.Contains(filter, "assortmentId="+small+","+large+","+scarf+","+capID) ||
				query.Get("stockType") != "freeStock" || query.Get("include") != "zeroLines" ||
				query.Get("withRecalculate") != "true" {
				t.Error("unexpected stock scope")
			}
			respond(w, []map[string]any{
				{"assortmentId": small, "storeId": storeA, "freeStock": 0},
				{"assortmentId": large, "storeId": storeA, "freeStock": json.Number("9007199254740993.125")},
				{"assortmentId": large, "storeId": storeB, "freeStock": nil},
				{"assortmentId": small, "storeId": nil, "freeStock": -2},
				{"assortmentId": scarf, "storeId": storeB, "freeStock": json.Number("-0.125")},
				{"assortmentId": scarf, "storeId": storeB, "freeStock": json.Number("-125e-3")},
			})
		default:
			t.Error("unexpected GET")
			w.WriteHeader(http.StatusNotFound)
		}
	})

	registry, err := integration.NewRegistry(a)
	if err != nil {
		t.Fatal(err)
	}
	adapter, ok := registry.Checker(ProviderID)
	if !ok {
		t.Fatal("provider not registered")
	}
	cfg := testConfig()
	cfg.ExpectedAccount = ""
	cfg.PriceType = ""
	cfg.CurrencyID = ""
	identity, err := adapter.CheckConnection(t.Context(), cfg, integration.BearerToken(token))
	if err != nil || identity.Account != acctA || len(identity.Stores) != 2 || len(identity.PriceTypes) != 1 {
		t.Fatalf("identity = %+v, error = %v", identity, err)
	}
	if identity.StoreNames[storeA] != "Основной склад" || identity.StoreNames[storeB] != "Основной склад" {
		t.Fatalf("store names not read from checked store identities: %+v", identity.StoreNames)
	}
	cfg.ExpectedAccount = identity.Account
	cfg.PriceType = identity.PriceTypes[0].ID
	cfg.CurrencyID = rubles
	reader, ok := registry.Catalog(ProviderID)
	if !ok {
		t.Fatal("catalog not registered")
	}
	snapshot, err := reader.ReadCatalog(t.Context(), cfg, integration.BearerToken(token))
	if err != nil {
		t.Fatal(err)
	}
	products := pageRows(t, snapshot.Products)
	offers := pageRows(t, snapshot.Offers)
	stock := pageRows(t, snapshot.Stock)
	if len(products) != 3 || len(offers) != 4 || len(stock) != 9 {
		t.Fatalf("counts = %d products, %d offers, %d observations", len(products), len(offers), len(stock))
	}
	if snapshot.PriceType != priceA || snapshot.CurrencyID != rubles {
		t.Fatal("snapshot missing price scope")
	}
	p := products[0]
	if p.Price.Money == nil || p.Price.Money.MinorUnits != 9007199254740993 || p.UpdatedAt.Format(time.RFC3339Nano) != "2026-11-26T11:15:16.123Z" ||
		p.ObservedAt.Before(snapshot.StartedAt) || p.ObservedAt.After(snapshot.FinishedAt) {
		t.Fatal("lost product price or timestamp")
	}
	s, l, solo, archived := offers[0], offers[1], offers[2], offers[3]
	if s.SKU != l.SKU || s.ParentID != shirt || l.ParentID != shirt || s.Size != "S" || l.Size != "L" ||
		s.Price.Money == nil || s.Price.Money.MinorUnits != 0 ||
		l.Price.Money == nil || l.Price.Money.MinorUnits != p.Price.Money.MinorUnits || l.Price.Origin != integration.PriceOriginUnknown {
		t.Fatal("incorrect variants or inferred price origin")
	}
	if solo.Kind != integration.Standalone || solo.Price.State != integration.PriceMissing || solo.Price.Money != nil ||
		!archived.Archived || archived.Price.State != integration.PriceUnknownCurrency || archived.Price.Money != nil {
		t.Fatal("incorrect standalone or archival normalization")
	}
	observations := make(map[stockKey]integration.StockObservation)
	for _, observation := range stock {
		observations[stockKey{observation.OfferID, observation.StoreID}] = observation
	}
	for _, tc := range []struct {
		key   stockKey
		state integration.StockState
		value integration.Decimal
	}{
		{stockKey{small, storeA}, integration.StockObserved, "0"},
		{stockKey{large, storeA}, integration.StockObserved, "9007199254740993.125"},
		{stockKey{large, storeB}, integration.StockUnavailable, ""},
		{stockKey{small, storeB}, integration.StockMissing, ""},
		{stockKey{small, ""}, integration.StockUnallocated, "-2"},
		{stockKey{scarf, storeB}, integration.StockNegative, "-0.125"},
	} {
		got := observations[tc.key]
		if got.State != tc.state || got.Kind != integration.FreeStock ||
			(tc.value == "" && got.Quantity != nil) || (tc.value != "" && (got.Quantity == nil || *got.Quantity != tc.value)) {
			t.Errorf("incorrect stock observation for %+v: %+v", tc.key, got)
		}
	}
	if snapshot.Identity.StoreNames[storeA] != "Основной склад" {
		t.Fatalf("snapshot lost checked store name: %+v", snapshot.Identity.StoreNames)
	}
}

func TestAccountBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name, account string
		changedRow    bool
		want          integration.ErrorCode
	}{
		{"store_account", acctB, false, integration.AccountMismatch},
		{"missing_store_account", "", false, integration.InvalidResponse},
		{"catalog_account", acctA, true, integration.AccountMismatch},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := testAdapter(t, false, func(w http.ResponseWriter, r *http.Request) {
				if connectionResponse(w, r, tc.account) {
					return
				}
				if !tc.changedRow || r.URL.Path != basePath+productsPath {
					t.Error("unexpected route after mismatch")
				}
				row := productJSON(shirt, false)
				row["accountId"] = acctB
				catalogPage(w, 0, 1, 1, row)
			})
			snapshot, err := a.ReadCatalog(t.Context(), testConfig(), integration.BearerToken(token))
			requireCode(t, err, tc.want)
			if !snapshot.StartedAt.IsZero() {
				t.Fatal("partial snapshot returned")
			}
		})
	}
}

func TestReadCatalogPagination(t *testing.T) {
	for _, tc := range []struct {
		name                             string
		first, second                    []map[string]any
		total, secondTotal, secondOffset int
		want                             integration.ErrorCode
	}{
		{"repeat", []map[string]any{productJSON(shirt, false)}, []map[string]any{productJSON(shirt, false)}, 2, 2, 1, integration.PaginationInconsistency},
		{"conflict", []map[string]any{productJSON(shirt, false)}, []map[string]any{{"id": shirt, "accountId": acctA, "archived": false, "name": "Changed", "updated": "2026-11-26 14:15:16"}}, 2, 2, 1, integration.PaginationInconsistency},
		{"drift", []map[string]any{productJSON(shirt, false)}, []map[string]any{productJSON(scarf, false)}, 2, 3, 1, integration.PaginationInconsistency},
		{"offset", []map[string]any{productJSON(shirt, false)}, []map[string]any{productJSON(scarf, false)}, 2, 2, 0, integration.PaginationInconsistency},
		{"missing_name", []map[string]any{{"id": shirt, "accountId": acctA, "archived": false}}, nil, 1, 0, 0, integration.InvalidResponse},
		{"records", []map[string]any{productJSON(shirt, false)}, nil, maxRows + 1, 0, 0, integration.ResourceLimitExceeded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := testAdapter(t, false, func(w http.ResponseWriter, r *http.Request) {
				if connectionResponse(w, r, acctA) {
					return
				}
				if r.URL.Path != basePath+productsPath || r.URL.Query().Get("filter") != "archived=false" {
					t.Error("expected traversal to stop on the failed product page")
				}
				if r.URL.Query().Get("offset") == "0" {
					catalogPage(w, 0, 1, tc.total, tc.first...)
					return
				}
				catalogPage(w, tc.secondOffset, 1, tc.secondTotal, tc.second...)
			})
			res, err := a.ReadCatalog(t.Context(), testConfig(), integration.BearerToken(token))
			requireCode(t, err, tc.want)
			if !res.StartedAt.IsZero() {
				t.Fatal("inconsistent results published")
			}
		})
	}
}

func TestReadCatalogEmptyAndEquivalentDuplicates(t *testing.T) {
	for _, empty := range []bool{true, false} {
		t.Run(strconv.FormatBool(empty), func(t *testing.T) {
			a := testAdapter(t, false, func(w http.ResponseWriter, r *http.Request) {
				if connectionResponse(w, r, acctA) {
					return
				}
				offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
				switch {
				case !empty && r.URL.Path == basePath+productsPath && r.URL.Query().Get("filter") == "archived=false":
					a := productJSON(shirt, false)
					if offset == 0 {
						catalogPage(w, offset, 2, 3, a, productJSON(scarf, false))
					} else {
						catalogPage(w, offset, 2, 3, a)
					}
				case r.URL.Path == basePath+stockPath:
					if empty {
						t.Error("unexpected stock report for empty catalog")
					}
					respond(w, []any{})
				default:
					catalogPage(w, offset, 2, 0)
				}
			})
			a.pageSize = 2
			snapshot, err := a.ReadCatalog(t.Context(), testConfig(), integration.BearerToken(token))
			if err != nil || snapshot.FinishedAt.IsZero() {
				t.Fatalf("catalog: %v", err)
			}
			want := 2
			if empty {
				want = 0
			}
			if len(pageRows(t, snapshot.Products)) != want || len(pageRows(t, snapshot.Offers)) != want {
				t.Fatal("unexpected normalized counts")
			}
		})
	}
}

func pageRows[T any](t *testing.T, pages []integration.Page[T]) []T {
	t.Helper()
	var rows []T
	for _, page := range pages {
		if page.Offset != len(rows) || len(page.Rows) != min(page.Limit, page.Total-page.Offset) {
			t.Fatal("invalid normalized page")
		}
		rows = append(rows, page.Rows...)
	}
	if len(pages) > 0 && len(rows) != pages[len(pages)-1].Total {
		t.Fatal("inconsistent normalized total")
	}
	return rows
}

func TestVariantCharacteristicLimit(t *testing.T) {
	a := testAdapter(t, false, func(w http.ResponseWriter, r *http.Request) {
		if connectionResponse(w, r, acctA) {
			return
		}
		switch {
		case r.URL.Query().Get("filter") == "archived=true":
			catalogPage(w, 0, 1, 0)
		case r.URL.Path == basePath+productsPath:
			catalogPage(w, 0, 1, 1, productJSON(shirt, false))
		case r.URL.Path == basePath+variantsPath:
			row := variantJSON(small, "S", "0")
			row["characteristics"] = make([]integration.Attribute, 65)
			catalogPage(w, 0, 1, 1, row)
		default:
			t.Error("unexpected route")
		}
	})
	result, err := a.ReadCatalog(t.Context(), testConfig(), integration.BearerToken(token))
	requireCode(t, err, integration.ResourceLimitExceeded)
	if !result.FinishedAt.IsZero() {
		t.Fatal("returned partial snapshot")
	}
}
