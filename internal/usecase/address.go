package usecase

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"srez/internal/entities"
)

var (
	ErrAddressLimited     = errors.New("address suggestions rate limited")
	ErrAddressUnavailable = errors.New("address suggestions unavailable")
	localityID            = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
	addressQuery          = regexp.MustCompile(`^[\pL\pN .'-]+$`)
	contactText           = regexp.MustCompile(`(?i)(?:[0-9]{5,}|(^|[ .'-])(?:кв|квартира|офис|тел|телефон|моб|позвоните|whatsapp|telegram|email|e-mail)([ .'-]|$))`)
)

type Locality struct{ ID, Level string }
type AddressHint struct {
	Label    string   `json:"label"`
	City     string   `json:"city,omitempty"`
	Region   string   `json:"region,omitempty"`
	Street   string   `json:"street,omitempty"`
	Scope    string   `json:"city_scope,omitempty"`
	Locality Locality `json:"-"`
}

type AddressProvider interface {
	Suggest(context.Context, string, *Locality) ([]AddressHint, error)
}
type AddressBudget interface {
	Reserve(context.Context, string, string) (bool, error)
}

type AddressSuggestions struct {
	provider AddressProvider
	budget   AddressBudget
	key      []byte
	slots    chan struct{}
}

func NewAddressSuggestions(provider AddressProvider, budget AddressBudget, key []byte) *AddressSuggestions {
	return &AddressSuggestions{provider: provider, budget: budget, key: key, slots: make(chan struct{}, 4)}
}

func (s *AddressSuggestions) digest(purpose, value string) []byte {
	mac := hmac.New(sha256.New, s.key)
	_, _ = fmt.Fprintf(mac, "srez/address/%s\x00%s", purpose, value)
	return mac.Sum(nil)
}
func (s *AddressSuggestions) scope(user int64, locality Locality) string {
	raw := fmt.Sprintf("%d:%s:%s:%d", user, locality.Level, locality.ID, time.Now().Add(20*time.Minute).Unix())
	return base64.RawURLEncoding.EncodeToString([]byte(raw)) + "." + base64.RawURLEncoding.EncodeToString(s.digest("locality", raw))
}
func (s *AddressSuggestions) locality(user int64, token string) (*Locality, error) {
	if len(token) > 180 {
		return nil, entities.ErrInvalidValue
	}
	encoded, tag, ok := strings.Cut(token, ".")
	raw, e1 := base64.RawURLEncoding.DecodeString(encoded)
	signature, e2 := base64.RawURLEncoding.DecodeString(tag)
	if !ok || e1 != nil || e2 != nil || !hmac.Equal(signature, s.digest("locality", string(raw))) {
		return nil, entities.ErrInvalidValue
	}
	fields := strings.Split(string(raw), ":")
	if len(fields) != 4 || fields[0] != strconv.FormatInt(user, 10) || !validLocality(Locality{ID: fields[2], Level: fields[1]}) {
		return nil, entities.ErrInvalidValue
	}
	expires, err := strconv.ParseInt(fields[3], 10, 64)
	if err != nil || expires <= time.Now().Unix() {
		return nil, entities.ErrInvalidValue
	}
	return &Locality{ID: fields[2], Level: fields[1]}, nil
}
func validLocality(l Locality) bool {
	return (l.Level == "city" || l.Level == "settlement") && localityID.MatchString(l.ID)
}

func hasContactText(query string) bool {
	if contactText.MatchString(query) {
		return true
	}
	digits := 0
	for _, r := range query {
		if unicode.IsDigit(r) {
			digits++
		}
	}
	return digits >= 7
}

func (s *AddressSuggestions) Lookup(ctx context.Context, user int64, ip, kind, query, scope string) ([]AddressHint, error) {
	query = strings.TrimSpace(query)
	if user <= 0 || len(query) > 320 || utf8.RuneCountInString(query) < 2 || utf8.RuneCountInString(query) > 80 ||
		!addressQuery.MatchString(query) || hasContactText(query) {
		return nil, entities.ErrInvalidValue
	}
	var local *Locality
	switch {
	case kind == "street":
		var err error
		local, err = s.locality(user, scope)
		if err != nil {
			return nil, err
		}
	case kind == "city" && scope == "":
	default:
		return nil, entities.ErrInvalidValue
	}
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	default:
		return nil, ErrAddressLimited
	}
	ctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	allowed, err := s.budget.Reserve(ctx, hex.EncodeToString(s.digest("user", strconv.FormatInt(user, 10))), hex.EncodeToString(s.digest("ip", ip)))
	if err != nil {
		return nil, ErrAddressUnavailable
	}
	if !allowed {
		return nil, ErrAddressLimited
	}
	rows, err := s.provider.Suggest(ctx, query, local)
	if err != nil {
		return nil, ErrAddressUnavailable
	}
	result := make([]AddressHint, 0, 8)
	for _, row := range rows {
		if len(result) == 8 {
			break
		}
		if local == nil {
			if !validLocality(row.Locality) {
				continue
			}
			row.Scope = s.scope(user, row.Locality)
		} else if row.Locality != *local {
			continue
		}
		result = append(result, row)
	}
	return result, nil
}
