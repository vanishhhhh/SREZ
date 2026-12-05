package main

import "testing"

func TestBrandPageV5WriteLimitRequiresLocalQA(t *testing.T) {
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
