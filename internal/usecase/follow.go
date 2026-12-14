package usecase

import (
	"context"
	"srez/internal/entities"
)

type FollowBrand struct {
	Brand     entities.Brand
	Following bool
	Followers int64
}
type Following interface {
	Directory(ctx context.Context, user, brand, offset int64, only bool) ([]FollowBrand, int64, int64, error)
	SetFollow(ctx context.Context, user, brand int64, on bool, digest []byte) error
}
