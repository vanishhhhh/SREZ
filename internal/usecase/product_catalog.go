package usecase

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"unicode"
	"unicode/utf8"

	"srez/internal/entities"
)

var (
	ErrInvalidProductQuery      = errors.New("invalid product query")
	ErrCatalogSearchUnavailable = errors.New("catalog search unavailable")
)

const (
	DefaultProductLimit = 20
	MaxProductLimit     = 100
)

// ProductQuery describes a public catalog selection. Prices are in kopecks.
type ProductQuery struct {
	FollowingUserID    int64 // Set only by the authenticated feed.
	Category           entities.ProductCategory
	BrandID            int64
	ProductIDs         []int64
	MinPrice, MaxPrice *int64
	Size, Color, Sort  string
	Search             string
	Page               int64
	Limit              int
}

func NormalizeProductQuery(q ProductQuery) (ProductQuery, error) {
	invalid := func(field string) (ProductQuery, error) {
		return ProductQuery{}, fmt.Errorf("%w: %s", ErrInvalidProductQuery, field)
	}
	q.Search = strings.TrimSpace(q.Search)
	if q.Search != "" && (!utf8.ValidString(q.Search) || utf8.RuneCountInString(q.Search) < 2 || utf8.RuneCountInString(q.Search) > 120 || len(strings.Fields(q.Search)) > 8 || strings.ContainsFunc(q.Search, unicode.IsControl)) {
		return invalid("q")
	}
	switch q.Category {
	case "", entities.CategoryTShirt, entities.CategoryHoodie, entities.CategoryPants,
		entities.CategoryOuterwear, entities.CategoryFootwear, entities.CategoryAccessories, entities.CategoryOther:
	default:
		return invalid("category")
	}
	if len(q.ProductIDs) > 0 && (q.BrandID <= 0 || !entities.ValidSelectionIDs(q.ProductIDs)) {
		return invalid("product_ids")
	}
	if q.BrandID < 0 {
		return invalid("brand_id")
	}
	if (q.MinPrice != nil && *q.MinPrice < 0) || (q.MaxPrice != nil && *q.MaxPrice < 0) ||
		(q.MinPrice != nil && q.MaxPrice != nil && *q.MinPrice > *q.MaxPrice) {
		return invalid("price range")
	}
	for _, value := range []*string{&q.Size, &q.Color} {
		*value = strings.TrimSpace(*value)
		if !utf8.ValidString(*value) || strings.ContainsFunc(*value, unicode.IsControl) {
			return invalid("size or color")
		}
		*value = strings.ToLower(*value)
	}
	if utf8.RuneCountInString(q.Size) > 20 {
		return invalid("size")
	}
	if q.Sort == "" {
		if q.Search != "" {
			q.Sort = "relevance"
		} else {
			q.Sort = "id_asc"
		}
	}
	switch q.Sort {
	case "recommended", "id_asc", "price_asc", "price_desc", "newest", "oldest", "relevance":
	default:
		return invalid("sort")
	}
	if q.Sort == "relevance" && q.Search == "" {
		return invalid("sort")
	}
	if q.Page == 0 {
		q.Page = 1
	}
	if q.Limit == 0 {
		q.Limit = DefaultProductLimit
	}
	if q.Page < 1 || q.Limit < 1 || q.Limit > MaxProductLimit || (q.Page-1) > math.MaxInt64/int64(q.Limit) {
		return invalid("pagination")
	}
	return q, nil
}

// Catalog read models are independent of HTTP DTOs and do not expose SQL rows.
type ProductCard struct {
	Product              entities.Product
	BrandName, BrandSlug string
	PreviewImageURL      string
	AverageRating        float64
	ReviewCount          int64
	Colors               []ProductCardColor
}

type ProductCardColor struct {
	ID              int64
	Color           string
	PreviewImageURL string
	Variants        []ProductCardVariant
}

type ProductCardVariant struct {
	ID    int64
	Size  string
	Stock int64
}

type ProductPage struct {
	Items []ProductCard
	Total int64
	Page  int64
	Limit int
}

func (p *Products) Browse(ctx context.Context, query ProductQuery) (*ProductPage, error) {
	query, err := NormalizeProductQuery(query)
	if err != nil {
		return nil, err
	}
	return p.repo.BrowsePublic(ctx, query)
}
