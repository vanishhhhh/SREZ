package entities

import (
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type DropFields struct {
	Title       string    `json:"title"`
	Description string    `json:"description"`
	Slug        string    `json:"slug"`
	UseBanner   bool      `json:"use_banner" db:"use_banner"`
	ReleaseAt   time.Time `json:"release_at" db:"release_at"`
	ProductIDs  []int64   `json:"product_ids" db:"-"`
}
type Drop struct {
	CoverMediaID  *int64     `json:"cover_media_id,omitempty" db:"cover_media_id"`
	LastError     *string    `json:"last_error,omitempty" db:"last_error"`
	NextAttemptAt *time.Time `json:"next_attempt_at,omitempty" db:"next_attempt_at"`
	Attempts      int        `json:"attempt_count" db:"attempt_count"`
	DropFields
	ID         int64      `json:"id"`
	BrandID    int64      `json:"brand_id" db:"brand_id"`
	Status     string     `json:"status"`
	Version    int64      `json:"version"`
	ReleasedAt *time.Time `json:"released_at,omitempty" db:"released_at"`
}

var dropSlug = regexp.MustCompile("^[a-z0-9]+(-[a-z0-9]+)*$")

func (f DropFields) Valid() bool {
	if strings.TrimSpace(f.Title) == "" || utf8.RuneCountInString(f.Title) > 120 || utf8.RuneCountInString(f.Description) > 4000 || strings.ContainsRune(f.Title+f.Description, 0) || len(f.Slug) > 80 || !dropSlug.MatchString(f.Slug) || f.ReleaseAt.IsZero() || len(f.ProductIDs) > 50 {
		return false
	}
	seen := map[int64]bool{}
	for _, id := range f.ProductIDs {
		if id <= 0 || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}
func (d *Drop) Transition(action string, now time.Time) error {
	switch {
	case action == "schedule" && d.Status == "draft" && len(d.ProductIDs) > 0 && d.ReleaseAt.After(now):
		d.Status = "scheduled"
	case action == "reschedule" && d.Status == "scheduled" && d.ReleaseAt.After(now):
	case action == "cancel" && (d.Status == "scheduled" || d.Status == "draft"):
		d.Status = "cancelled"
	case action == "archive" && d.Status == "released":
		d.Status = "archived"
	case action == "release" && d.Status == "scheduled" && !now.Before(d.ReleaseAt):
		d.Status = "released"
		d.ReleasedAt = &now
	default:
		return ErrInvalidTransition
	}
	return nil
}
