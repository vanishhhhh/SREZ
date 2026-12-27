package usecase

import (
	"context"
	"srez/internal/entities"
	"strings"
	"unicode/utf8"
)

type FollowBrand struct {
	Brand     entities.Brand
	Following bool
	Followers int64
}
type Following interface {
	Directory(ctx context.Context, user, brand, offset int64, only bool, search string) ([]FollowBrand, int64, int64, error)
	SetFollow(ctx context.Context, user, brand int64, on bool, digest []byte) error
}

// NormalizeBrandSearch bounds raw input before whitespace folding.
func NormalizeBrandSearch(raw string) (string, bool) {
	if len(raw) > 400 || !utf8.ValidString(raw) || utf8.RuneCountInString(raw) > 100 || strings.ContainsRune(raw, 0) {
		return "", false
	}
	return strings.Join(strings.Fields(raw), " "), true
}
