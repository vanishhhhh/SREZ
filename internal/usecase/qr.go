package usecase

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"srez/internal/entities"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type QR struct {
	ID      int64     `json:"id"`
	Name    string    `json:"name"`
	Code    string    `db:"public_code" json:"-"`
	Active  bool      `json:"active"`
	Visits  int64     `json:"visits"`
	Follows int64     `json:"follows"`
	Created time.Time `db:"created_at" json:"created_at"`
	URL     string    `json:"url"`
}
type QRChange struct {
	Name   *string `json:"name"`
	Active *bool   `json:"active"`
}
type QRStore interface {
	ResolveQR(context.Context, string, []byte) (int64, string, error)
}
type qrTx interface {
	Codes(context.Context, int64, int64) ([]QR, error)
	UpdateCode(context.Context, int64, string, QRChange) error
}

// BrandQR runs authorization and any mutation under the same brand lock.
func (m *Management) BrandQR(ctx context.Context, user, brand, id, before int64, change *QRChange) ([]QR, error) {
	var result []QR
	err := m.brand(ctx, user, brand, studioEdit, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		store, ok := tx.(qrTx)
		if !ok {
			return ErrForbidden
		}
		if change != nil {
			if change.Name == nil && (id == 0 || change.Active == nil) || id == 0 && change.Active != nil {
				return entities.ErrInvalidValue
			}
			if change.Name != nil {
				name := strings.TrimSpace(*change.Name)
				if name == "" || utf8.RuneCountInString(name) > 100 || strings.ContainsFunc(name, unicode.IsControl) {
					return entities.ErrInvalidValue
				}
				change.Name = &name
			}
			var token [16]byte
			if id == 0 {
				if _, err := rand.Read(token[:]); err != nil {
					return err
				}
			}
			return store.UpdateCode(ctx, id, hex.EncodeToString(token[:]), *change)
		}
		var err error
		result, err = store.Codes(ctx, id, before)
		if err == nil && id > 0 && len(result) == 0 {
			return ErrResourceHidden
		}
		return err
	})
	return result, err
}
