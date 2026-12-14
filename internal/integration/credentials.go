package integration

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"regexp"
	"strings"
)

const CredentialAlgorithm = "AES-256-GCM"
const CredentialEnvelopeVersion = 1

var ErrCredentialUnavailable = errors.New("CRM credential unavailable")
var keyIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)

type CredentialScope struct {
	BrandID, ConnectionID, Generation int64
	Provider                          ProviderID
}

type CredentialEnvelope struct {
	Version    int    `db:"envelope_version"`
	Algorithm  string `db:"algorithm"`
	KeyID      string `db:"key_id"`
	Nonce      []byte `db:"nonce"`
	Ciphertext []byte `db:"ciphertext"`
}

type CredentialKeys struct {
	active string
	keys   map[string]cipher.AEAD
}

// ParseCredentialKeys accepts ID:base64 pairs. Only the active ID can encrypt.
// Keep retired IDs configured until all readable envelopes have been replaced.
func ParseCredentialKeys(active, encoded string, reserved ...[]byte) (*CredentialKeys, error) {
	if !keyIDPattern.MatchString(active) || len(encoded) > 4096 {
		return nil, ErrCredentialUnavailable
	}
	keys := make(map[string]cipher.AEAD)
	seen := map[[32]byte]bool{{}: true}
	for _, raw := range reserved {
		if len(raw) == 32 {
			seen[[32]byte(raw)] = true
		}
	}
	for _, entry := range strings.Split(encoded, ",") {
		id, value, ok := strings.Cut(entry, ":")
		if !ok || !keyIDPattern.MatchString(id) || keys[id] != nil {
			return nil, ErrCredentialUnavailable
		}
		raw, err := base64.StdEncoding.Strict().DecodeString(value)
		if err != nil || len(raw) != 32 || base64.StdEncoding.EncodeToString(raw) != value {
			return nil, ErrCredentialUnavailable
		}
		key := [32]byte(raw)
		clear(raw)
		if seen[key] {
			return nil, ErrCredentialUnavailable
		}
		seen[key] = true
		block, err := aes.NewCipher(key[:])
		clear(key[:])
		if err != nil {
			return nil, ErrCredentialUnavailable
		}
		aead, err := cipher.NewGCM(block)
		if err != nil {
			return nil, ErrCredentialUnavailable
		}
		keys[id] = aead
	}
	if keys[active] == nil {
		return nil, ErrCredentialUnavailable
	}
	return &CredentialKeys{active: active, keys: keys}, nil
}

func (s CredentialScope) valid() bool {
	return s.BrandID > 0 && s.ConnectionID > 0 && s.Generation > 0 &&
		len(s.Provider) > 0 && len(s.Provider) <= 64
}

func credentialAAD(scope CredentialScope, id string) []byte {
	aad := []byte("srez.crm.credentials\x00")
	aad = append(aad, CredentialEnvelopeVersion, byte(len(id)))
	aad = append(aad, id...)
	aad = binary.BigEndian.AppendUint64(aad, uint64(scope.BrandID))
	aad = binary.BigEndian.AppendUint64(aad, uint64(scope.ConnectionID))
	aad = append(aad, byte(len(scope.Provider)))
	aad = append(aad, scope.Provider...)
	return binary.BigEndian.AppendUint64(aad, uint64(scope.Generation))
}

func (k *CredentialKeys) Seal(scope CredentialScope, credential Credentials) (CredentialEnvelope, error) {
	token := []byte(credential.BearerToken())
	defer clear(token)
	if k == nil || k.keys[k.active] == nil || !scope.valid() || len(token) < 16 || len(token) > 2048 {
		return CredentialEnvelope{}, ErrCredentialUnavailable
	}
	aead := k.keys[k.active]
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return CredentialEnvelope{}, ErrCredentialUnavailable
	}
	return CredentialEnvelope{
		Version: CredentialEnvelopeVersion, Algorithm: CredentialAlgorithm, KeyID: k.active,
		Nonce: nonce, Ciphertext: aead.Seal(nil, nonce, token, credentialAAD(scope, k.active)),
	}, nil
}

func (k *CredentialKeys) Open(scope CredentialScope, envelope CredentialEnvelope) (Credentials, error) {
	if k == nil || !scope.valid() || envelope.Version != CredentialEnvelopeVersion ||
		envelope.Algorithm != CredentialAlgorithm {
		return Credentials{}, ErrCredentialUnavailable
	}
	aead := k.keys[envelope.KeyID]
	if aead == nil || len(envelope.Nonce) != aead.NonceSize() ||
		len(envelope.Ciphertext) < 16+aead.Overhead() || len(envelope.Ciphertext) > 2048+aead.Overhead() {
		return Credentials{}, ErrCredentialUnavailable
	}
	plaintext, err := aead.Open(nil, envelope.Nonce, envelope.Ciphertext, credentialAAD(scope, envelope.KeyID))
	if err != nil {
		return Credentials{}, ErrCredentialUnavailable
	}
	defer clear(plaintext)
	return BearerToken(string(plaintext)), nil
}
