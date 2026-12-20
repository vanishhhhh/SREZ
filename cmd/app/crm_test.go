package main

import (
	"bytes"
	"encoding/base64"
	"testing"

	"srez/internal/config"
)

func TestCRMWiringFailsClosed(t *testing.T) {
	key := bytes.Repeat([]byte{42}, 32)
	t.Setenv("SREZ_CRM_KEYS", "test:"+base64.StdEncoding.EncodeToString(key))
	t.Setenv("SREZ_CRM_ACTIVE_KEY_ID", "test")
	t.Setenv("SREZ_CRM_PILOT_BRANDS", "1,2")
	t.Setenv("SREZ_CRM_ENABLED", "")
	if buildCRM(nil, config.Auth{}) != nil {
		t.Fatal("CRM must require explicit activation")
	}
	t.Setenv("SREZ_CRM_ENABLED", "true")
	if buildCRM(nil, config.Auth{JWTKey: key}) != nil {
		t.Fatal("CRM must require an independent key")
	}
	t.Setenv("SREZ_CRM_ACTIVE_KEY_ID", "absent")
	if buildCRM(nil, config.Auth{}) != nil {
		t.Fatal("CRM must require a configured active key")
	}
	t.Setenv("SREZ_CRM_ACTIVE_KEY_ID", "test")
	t.Setenv("SREZ_CRM_PILOT_BRANDS", "all")
	if buildCRM(nil, config.Auth{}) == nil {
		t.Fatal("all should enable CRM with independent keys")
	}
	t.Setenv("SREZ_CRM_PILOT_BRANDS", "")
	if buildCRM(nil, config.Auth{}) != nil {
		t.Fatal("CRM must require an explicit pilot brand")
	}
}
