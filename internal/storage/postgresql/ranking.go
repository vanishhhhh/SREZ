package postgresql

import (
	"fmt"
	"math"
	"time"

	"srez/internal/usecase"
)

// rankedCatalog uses the same visibility, search and variant predicates as
// the count. No ranked candidates cross the DB boundary before pagination.
// A zero instant uses a shared UTC day boundary, never a client timestamp.
func rankedCatalog(q usecase.ProductQuery, cfg usecase.RankingConfig, at time.Time, explain bool) (string, []any, error) {
	if err := cfg.Validate(); err != nil {
		return "", nil, err
	}
	selection, args := catalogSelection(q)
	bind := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	clock := "date_trunc('day',transaction_timestamp(),'UTC')"
	if !at.IsZero() {
		clock = bind(at) + "::timestamptz"
	}
	// The stock predicate in catalogSelection already requires a single
	// matching in-stock combination when either variant filter is present.
	stock := `EXISTS (SELECT FROM product_colors c JOIN product_variants v ON v.product_color_id=c.id
 WHERE c.product_id=p.id AND v.stock>0)`
	if q.Size != "" || q.Color != "" {
		stock = "true"
	}
	sql := `WITH candidates AS MATERIALIZED (
 SELECT p.id,p.brand_id,p.catalog_words,p.catalog_material,p.first_published_at,b.first_activated_at,
 (` + stock + `)::int AS available` + selection + `
), photos AS (
 SELECT c.product_id,
 count(DISTINCT CASE WHEN m.image_digest IS NOT NULL THEN encode(m.image_digest,'hex')
   WHEN i.url IS NOT NULL THEN 'url:'||split_part(split_part(i.url,'?',1),'#',1)
   ELSE 'legacy' END) AS n
 FROM candidates x JOIN product_colors c ON c.product_id=x.id
 JOIN product_color_images i ON i.product_color_id=c.id
 LEFT JOIN media_assets m ON m.id=i.media_id
 WHERE i.url IS NOT NULL OR m.state='ready'
 GROUP BY c.product_id
), factors AS MATERIALIZED (
 SELECT x.id,x.brand_id,x.first_published_at,x.first_activated_at,x.available,
 (CASE WHEN n>0 THEN .35 + .25*least(1.,(n-1)::float8/(` + bind(cfg.PhotoCap) + `::int-1)) ELSE 0 END
 + .25*least(1.,x.catalog_words::float8/` + bind(cfg.WordCap) + `::int)
 + CASE WHEN x.catalog_material THEN .15 ELSE 0 END
 )::float8 AS quality,
 power(0.5::float8,greatest(0,extract(epoch FROM (` + clock + `-x.first_published_at))::float8)/86400/` + bind(cfg.FreshDays) + `::float8) AS freshness,
 CASE WHEN x.first_activated_at IS NULL THEN 0 ELSE
 power(0.5::float8,greatest(0,extract(epoch FROM (` + clock + `-x.first_activated_at))::float8)/86400/` + bind(cfg.BrandDays) + `::float8) END AS discovery
 FROM candidates x LEFT JOIN photos ON photos.product_id=x.id
), scores AS (
 SELECT *,quality*` + bind(cfg.Quality) + `::float8 + freshness*` + bind(cfg.Freshness) + `::float8
 + discovery*` + bind(cfg.Discovery) + `::float8 + available*` + bind(cfg.Availability) + `::float8 AS base FROM factors
), diversified AS (
 SELECT *,CASE WHEN min(brand_id) OVER ()=max(brand_id) OVER () THEN 0 ELSE
 ` + bind(cfg.Diversity) + `::float8 * ln((row_number() OVER (PARTITION BY brand_id ORDER BY base DESC,id))::float8)
 END AS penalty FROM scores
) `
	// Before position K, at most K rows of either availability class can
	// be consumed. A smaller page must never reset the block counters.
	offset := (q.Page - 1) * int64(q.Limit)
	end := min(offset, math.MaxInt64-int64(q.Limit)) + int64(q.Limit)
	prefix := bind(end)
	projection := "id,available,base,base-penalty AS score"
	if explain {
		projection = "*,base-penalty AS score"
	}
	sql += `, ranked AS MATERIALIZED (
 SELECT ` + projection + ` FROM diversified
 ), candidates_prefix AS (
 (SELECT id,available,base,score FROM ranked WHERE available=1 ORDER BY score DESC,base DESC,id LIMIT ` + prefix + `)
 UNION ALL
 (SELECT id,available,base,score FROM ranked WHERE available=0 ORDER BY score DESC,base DESC,id LIMIT ` + prefix + `)
 ), streams AS (
 SELECT array_agg(id ORDER BY score DESC,base DESC,id) ids,
        array_agg(available ORDER BY score DESC,base DESC,id) stocked FROM candidates_prefix
 ), page AS (
 SELECT g.id,g.pos FROM streams CROSS JOIN LATERAL
 catalog_guard(ids,stocked,` + bind(cfg.BlockSize) + `,` + bind(cfg.MinAvailable) + `,` + bind(offset) + `,` + bind(q.Limit) + `)
 WITH ORDINALITY AS g(id,pos)
 ) `
	if explain {
		return sql + "SELECT r.* FROM page JOIN ranked r USING(id) ORDER BY page.pos", args, nil
	}
	return sql + "SELECT " + productColumns + `, b.name AS brand_name,b.slug AS brand_slug
 FROM page JOIN products p ON p.id=page.id JOIN brands b ON b.id=p.brand_id
 ORDER BY page.pos`, args, nil
}
