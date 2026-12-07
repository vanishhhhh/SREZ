package usecase

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	ErrReviewInvalid   = errors.New("invalid review")
	ErrReviewNotFound  = errors.New("review not found")
	ErrReviewForbidden = errors.New("confirmed purchase required")
	ErrReviewExists    = errors.New("review already exists")
	ErrReviewRate      = errors.New("review rate limited")
)

type ReviewAuthor struct {
	ID          int64  `json:"id" db:"author_id"`
	DisplayName string `json:"display_name" db:"display_name"`
}
type Review struct {
	ID        int64        `json:"id" db:"id"`
	ProductID int64        `json:"product_id" db:"product_id"`
	Rating    int          `json:"rating" db:"rating"`
	Text      string       `json:"text" db:"body"`
	Author    ReviewAuthor `json:"author" db:"author"`
	CreatedAt time.Time    `json:"created_at" db:"created_at"`
	UpdatedAt time.Time    `json:"updated_at" db:"updated_at"`
}
type ReviewPage struct {
	Reviews            []Review         `json:"reviews"`
	AverageRating      float64          `json:"average_rating"`
	ReviewCount        int64            `json:"review_count"`
	RatingDistribution map[string]int64 `json:"rating_distribution"`
	Page               int              `json:"page"`
	Limit              int              `json:"limit"`
}
type ReviewRepository interface {
	ListReviews(context.Context, int64, string, int, int) (*ReviewPage, error)
	MyReview(context.Context, int64, int64) (*Review, bool, error)
	WriteReview(context.Context, int64, int64, string, int, string) (*Review, error)
}
type Reviews struct{ repo ReviewRepository }

func NewReviews(r ReviewRepository) *Reviews { return &Reviews{r} }
func (r *Reviews) List(ctx context.Context, p int64, sort string, page, limit int) (*ReviewPage, error) {
	if p <= 0 || page < 1 || page > 100000 || limit < 1 || limit > 100 || (sort != "newest" && sort != "oldest" && sort != "rating_high" && sort != "rating_low") {
		return nil, ErrReviewInvalid
	}
	return r.repo.ListReviews(ctx, p, sort, page, limit)
}
func (r *Reviews) Mine(ctx context.Context, p, u int64) (*Review, bool, error) {
	return r.repo.MyReview(ctx, p, u)
}
func (r *Reviews) Write(ctx context.Context, p, u int64, method string, rating int, body string) (*Review, error) {
	body = strings.TrimSpace(body)
	if p <= 0 || u <= 0 || (method != "delete" && (rating < 1 || rating > 5 || !utf8.ValidString(body) || strings.ContainsRune(body, 0) || utf8.RuneCountInString(body) < 1 || utf8.RuneCountInString(body) > 2000)) {
		return nil, ErrReviewInvalid
	}
	return r.repo.WriteReview(ctx, p, u, method, rating, body)
}
