package postgresql

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"srez/internal/usecase"
)

// Only these server-owned ORDER BY expressions can enter the query text.
var productSortSQL = map[string]string{
	"id_asc":     "p.id ASC",
	"price_asc":  "p.price_kopecks ASC, p.id ASC",
	"price_desc": "p.price_kopecks DESC, p.id ASC",
	"newest":     "p.first_published_at DESC, p.id DESC",
	"oldest":     "p.first_published_at ASC, p.id ASC",
}

func catalogSelection(q usecase.ProductQuery) (string, []any) {
	var conditions strings.Builder
	conditions.WriteString(publicProducts)
	args := []any{}
	add := func(expression string, value any) {
		args = append(args, value)
		conditions.WriteString(fmt.Sprintf(expression, len(args)))
	}
	if q.FollowingUserID != 0 {
		add(" AND EXISTS (SELECT 1 FROM brand_follows f WHERE f.user_id=$%d AND f.brand_id=p.brand_id)", q.FollowingUserID)
	}
	if q.Category != "" {
		add(" AND p.category = $%d", q.Category)
	}
	if len(q.ProductIDs) > 0 {
		add(" AND p.id = ANY($%d)", pq.Array(q.ProductIDs))
	}
	if q.BrandID != 0 {
		add(" AND p.brand_id = $%d", q.BrandID)
	}
	if q.MinPrice != nil {
		add(" AND p.price_kopecks >= $%d", *q.MinPrice)
	}
	if q.MaxPrice != nil {
		add(" AND p.price_kopecks <= $%d", *q.MaxPrice)
	}
	if q.Size != "" || q.Color != "" {
		conditions.WriteString(` AND EXISTS (SELECT 1 FROM product_colors fc JOIN product_variants fv ON fv.product_color_id = fc.id WHERE fc.product_id = p.id AND fv.stock > 0`)
		if q.Size != "" {
			add(" AND fv.size_key = $%d", q.Size)
		}
		if q.Color != "" {
			add(" AND fc.color_key = $%d", q.Color)
		}
		conditions.WriteString(")")
	}
	if q.Search != "" {
		// Each token may match a different field. Independent candidate sets
		// keep product and brand indexes usable before the public join.
		for _, token := range strings.Fields(q.Search) {
			args = append(args, token)
			n := len(args)
			escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(strings.ToLower(token))
			args = append(args, "%"+escaped+"%")
			conditions.WriteString(fmt.Sprintf(` AND p.id IN (
              SELECT sp.id FROM products sp WHERE sp.status = 'published' AND (
                sp.search_ru @@ plainto_tsquery('russian', $%[1]d) OR sp.search_en @@ plainto_tsquery('english', $%[1]d)
                OR lower(sp.name) LIKE $%[2]d ESCAPE '\' OR lower(sp.description) LIKE $%[2]d ESCAPE '\'
                OR lower(sp.search_category) LIKE $%[2]d ESCAPE '\'
                OR lower(sp.name) %%> lower($%[1]d) OR lower(sp.description) %%> lower($%[1]d)
                OR lower(sp.search_category) %%> lower($%[1]d)
              ) UNION
              SELECT bp.id FROM brands sb JOIN products bp ON bp.brand_id=sb.id
              WHERE sb.status='active' AND bp.status='published' AND (
                to_tsvector('russian', sb.name) @@ plainto_tsquery('russian', $%[1]d)
                OR to_tsvector('english', sb.name) @@ plainto_tsquery('english', $%[1]d)
                OR lower(sb.name) LIKE $%[2]d ESCAPE '\' OR lower(sb.name) %%> lower($%[1]d)
              ))`, n, n+1))
		}
		// Keep the original phrase for relevance without introducing raw SQL.
		args = append(args, q.Search)
		conditions.WriteString(fmt.Sprintf(" AND length($%d::text) > 0", len(args)))
	}

	return conditions.String(), args
}

// BrowsePublic uses at most four statements regardless of the page length:
// count, products with brands, ratings, and colors/variants with their first images.
// All statements share one snapshot, including the count and stock indicators.
func (p *Products) BrowsePublic(ctx context.Context, query usecase.ProductQuery) (*usecase.ProductPage, error) {
	q, err := usecase.NormalizeProductQuery(query)
	if err != nil {
		return nil, err
	}
	// Publication history and ranking signals live only in PostgreSQL.
	indexedSort := q.Sort == "id_asc" || q.Sort == "price_asc" || q.Sort == "price_desc"
	if indexedSort && len(q.ProductIDs) == 0 && q.FollowingUserID == 0 && p.index != nil && q.Search == "" {
		return p.browseIndexed(ctx, q)
	}
	if q.Search != "" || q.Sort == "recommended" {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
	}
	tx, err := p.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	page := &usecase.ProductPage{Items: []usecase.ProductCard{}, Page: q.Page, Limit: q.Limit}
	selection, args := catalogSelection(q)
	if q.Sort == "recommended" {
		// Set the transaction-local planner option in the existing count round trip.
		var jit string
		err = tx.QueryRowxContext(ctx, "SELECT count(*),set_config('jit','off',true)"+selection, args...).Scan(&page.Total, &jit)
	} else {
		err = tx.GetContext(ctx, &page.Total, "SELECT count(*)"+selection, args...)
	}
	if err != nil {
		return nil, err
	}
	var rows []productCardRow
	order := productSortSQL[q.Sort]
	if q.Sort == "relevance" {
		if q.Search == "" {
			order = "p.id ASC"
		} else {
			phrase := len(args)
			firstToken := phrase - 2*len(strings.Fields(q.Search))
			parts := []string{fmt.Sprintf(`CASE WHEN lower(p.name) = lower($%d) THEN 10 ELSE 0 END`, phrase)}
			for i := range strings.Fields(q.Search) {
				n := firstToken + 2*i
				parts = append(parts, fmt.Sprintf(`((CASE WHEN lower(p.name) = lower($%[1]d) THEN 4 ELSE 0 END) +
                    (CASE WHEN lower(b.name) = lower($%[1]d) THEN 2 ELSE 0 END) +
                    4*word_similarity(lower($%[1]d), lower(p.name)) +
                    2*word_similarity(lower($%[1]d), lower(b.name)) +
                    word_similarity(lower($%[1]d), lower(p.search_category)) +
                    ts_rank(p.search_ru, plainto_tsquery('russian', $%[1]d)) +
                    ts_rank(p.search_en, plainto_tsquery('english', $%[1]d)) +
                    ts_rank(to_tsvector('russian', b.name), plainto_tsquery('russian', $%[1]d)) +
                    ts_rank(to_tsvector('english', b.name), plainto_tsquery('english', $%[1]d)))`, n))
			}
			order = "(" + strings.Join(parts, " + ") + ") DESC, p.id ASC"
		}
	}
	var statement string
	if q.Sort == "recommended" {
		statement, args, err = rankedCatalog(q, p.ranking, time.Time{}, false)
		if err != nil {
			return nil, err
		}
	} else {
		args = append(args, q.Limit, (q.Page-1)*int64(q.Limit))
		statement = "SELECT " + productColumns + ", b.name AS brand_name, b.slug AS brand_slug" + selection +
			" ORDER BY " + order + fmt.Sprintf(" LIMIT $%d OFFSET $%d", len(args)-1, len(args))
	}
	if err = tx.SelectContext(ctx, &rows, statement, args...); err != nil {
		return nil, err
	}
	if err = loadCards(ctx, tx, page, rows); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return page, nil
}

func loadCards(ctx context.Context, tx *sqlx.Tx, page *usecase.ProductPage, rows []productCardRow) error {
	ids := make([]int64, 0, len(rows))
	positions := make(map[int64]int, len(rows))
	for _, row := range rows {
		product, err := row.product()
		if err != nil {
			return err
		}
		positions[product.ID()] = len(page.Items)
		ids = append(ids, product.ID())
		page.Items = append(page.Items, usecase.ProductCard{
			Product: *product, BrandName: row.BrandName, BrandSlug: row.BrandSlug, Colors: []usecase.ProductCardColor{},
		})
	}
	return loadCardChildren(ctx, tx, page.Items, ids, positions)
}

type productCardRow struct {
	productRow
	BrandName string `db:"brand_name"`
	BrandSlug string `db:"brand_slug"`
}

func loadCardChildren(ctx context.Context, tx *sqlx.Tx, cards []usecase.ProductCard, ids []int64, positions map[int64]int) error {
	var err error
	if len(ids) > 0 {
		var ratings []struct {
			ProductID int64   `db:"product_id"`
			Average   float64 `db:"average"`
			Count     int64   `db:"count"`
		}
		if err := tx.SelectContext(ctx, &ratings, `SELECT product_id, AVG(rating)::float8 AS average, COUNT(*) AS count FROM product_reviews WHERE product_id = ANY($1) GROUP BY product_id`, pq.Array(ids)); err != nil {
			return err
		}
		for _, rating := range ratings {
			card := &cards[positions[rating.ProductID]]
			card.AverageRating, card.ReviewCount = rating.Average, rating.Count
		}
		var children []struct {
			ProductID       int64          `db:"product_id"`
			ColorID         int64          `db:"color_id"`
			Color           string         `db:"color"`
			PreviewImageURL string         `db:"preview_image_url"`
			VariantID       sql.NullInt64  `db:"variant_id"`
			Size            sql.NullString `db:"size"`
			Stock           sql.NullInt64  `db:"stock"`
		}
		err = tx.SelectContext(ctx, &children, `SELECT c.product_id, c.id AS color_id, c.color,
 COALESCE(image.url, '') AS preview_image_url, v.id AS variant_id, v.size, v.stock
 FROM product_colors c
 LEFT JOIN LATERAL (SELECT COALESCE(url,'/media/assets/'||media_id::text||'/content') AS url FROM product_color_images WHERE product_color_id = c.id ORDER BY position LIMIT 1) image ON true
 LEFT JOIN product_variants v ON v.product_color_id = c.id
 WHERE c.product_id = ANY($1) ORDER BY c.product_id, c.id, v.id`, pq.Array(ids))
		if err != nil {
			return err
		}
		colorPositions := map[int64]int{}
		for _, child := range children {
			card := &cards[positions[child.ProductID]]
			colorIndex, exists := colorPositions[child.ColorID]
			if !exists {
				colorIndex = len(card.Colors)
				colorPositions[child.ColorID] = colorIndex
				card.Colors = append(card.Colors, usecase.ProductCardColor{
					ID: child.ColorID, Color: child.Color, PreviewImageURL: child.PreviewImageURL,
					Variants: []usecase.ProductCardVariant{},
				})
				if card.PreviewImageURL == "" {
					card.PreviewImageURL = child.PreviewImageURL
				}
			}
			if child.VariantID.Valid {
				card.Colors[colorIndex].Variants = append(card.Colors[colorIndex].Variants, usecase.ProductCardVariant{
					ID: child.VariantID.Int64, Size: child.Size.String, Stock: child.Stock.Int64,
				})
			}
		}
	}
	return nil
}
