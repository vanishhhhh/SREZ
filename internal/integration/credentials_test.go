package integration

import (
	"bytes"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
)

func testKey(char byte) string {
	return base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{char}, 32))
}

func TestCredentialEnvelopeScopeAndRotation(t *testing.T) {
	encoded := "old:" + testKey('o') + ",next:" + testKey('n')
	old, err := ParseCredentialKeys("old", encoded)
	if err != nil {
		t.Fatal(err)
	}
	scope := CredentialScope{BrandID: 1, ConnectionID: 2, Generation: 3, Provider: "moysklad"}
	marker := "synthetic-secret-encryption-marker"
	envelope, err := old.Seal(scope, BearerToken(marker))
	if err != nil {
		t.Fatal(err)
	}
	second, err := old.Seal(scope, BearerToken(marker))
	if err != nil || bytes.Equal(envelope.Nonce, second.Nonce) || bytes.Contains(envelope.Ciphertext, []byte(marker)) {
		t.Fatal("invalid encrypted envelope")
	}
	next, err := ParseCredentialKeys("next", encoded)
	if err != nil {
		t.Fatal(err)
	}
	credential, err := next.Open(scope, envelope)
	if err != nil || credential.BearerToken() != marker {
		t.Fatal("rotation must preserve reads with the old key")
	}
	replacement, err := next.Seal(scope, BearerToken(marker))
	if err != nil || replacement.KeyID != "next" {
		t.Fatal("rotation must encrypt with the active key")
	}
	for _, changed := range []CredentialScope{
		{BrandID: 5, ConnectionID: 2, Generation: 3, Provider: "moysklad"},
		{BrandID: 1, ConnectionID: 5, Generation: 3, Provider: "moysklad"},
		{BrandID: 1, ConnectionID: 2, Generation: 5, Provider: "moysklad"},
		{BrandID: 1, ConnectionID: 2, Generation: 3, Provider: "other"},
	} {
		if _, err := next.Open(changed, envelope); !errors.Is(err, ErrCredentialUnavailable) || strings.Contains(err.Error(), marker) {
			t.Fatal("envelope accepted a different scope or leaked plaintext")
		}
	}
	envelope.Ciphertext[0] ^= 1
	if _, err := next.Open(scope, envelope); !errors.Is(err, ErrCredentialUnavailable) {
		t.Fatal("modified ciphertext was accepted")
	}
}

func TestMissingCredentialKey(t *testing.T) {
	for _, encoded := range []string{"", "old:x", "old:" + testKey(0), "next:" + testKey('n')} {
		if _, err := ParseCredentialKeys("old", encoded); !errors.Is(err, ErrCredentialUnavailable) {
			t.Fatal("invalid or absent active key accepted")
		}
	}
	var keys *CredentialKeys
	if _, err := keys.Seal(CredentialScope{}, BearerToken("synthetic-secret")); !errors.Is(err, ErrCredentialUnavailable) {
		t.Fatal("unconfigured encryption accepted")
	}
}
