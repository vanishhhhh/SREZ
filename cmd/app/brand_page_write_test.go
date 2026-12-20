package main

import "testing"

func TestBrandPageV5WriteLimitLocalQA(t *testing.T) {
	t.Setenv("SREZ_BRAND_PAGE_SCHEMA_MAX_WRITE", "5")
	t.Setenv("SREZ_BRAND_PAGE_V5_ISOLATED_QA", "false")
	t.Setenv("SREZ_AUTH_LOCAL_HTTP", "true")
	t.Setenv("SREZ_PUBLIC_ORIGIN", "http://localhost:5175")
	if _, err := buildManagement(nil); err == nil {
		t.Fatal("V5 writes enabled outside isolated QA")
	}

	t.Setenv("SREZ_BRAND_PAGE_V5_ISOLATED_QA", "true")
	t.Setenv("SREZ_PUBLIC_ORIGIN", "https://srez.example")
	if _, err := buildManagement(nil); err == nil {
		t.Fatal("V5 writes enabled outside the loopback QA origin")
	}

	t.Setenv("SREZ_PUBLIC_ORIGIN", "http://localhost:5175")
	if _, err := buildManagement(nil); err != nil {
		t.Fatal(err)
	}
}

func TestBrandPageVoltaWriteLimit(t *testing.T) {
	t.Setenv("SREZ_BRAND_PAGE_V5_ISOLATED_QA", "false")
	for _, tc := range []struct {
		origin, localHTTP, limit string
		allowed                  bool
	}{
		{"https://srez.store", "false", "5", true},
		{"https://srez.store", "false", "4", true},
		{"https://srez.store", "false", "6", false},
		{"https://srez.store", "true", "5", false},
		{"http://srez.store", "false", "5", false},
		{"https://srez.example", "false", "5", false},
	} {
		t.Setenv("SREZ_PUBLIC_ORIGIN", tc.origin)
		t.Setenv("SREZ_AUTH_LOCAL_HTTP", tc.localHTTP)
		t.Setenv("SREZ_BRAND_PAGE_SCHEMA_MAX_WRITE", tc.limit)
		if _, err := buildManagement(nil); (err == nil) != tc.allowed {
			t.Errorf("%+v: unexpected result: %v", tc, err)
		}
	}
}
