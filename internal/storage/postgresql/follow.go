package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"srez/internal/usecase"
	"strconv"
	"strings"
	"time"
)

func (b *Brands) SetFollow(ctx context.Context, user, brand int64, on bool, digest []byte) error {
	if !on {
		_, err := b.db.ExecContext(ctx, "DELETE FROM brand_follows WHERE user_id=$1 AND brand_id=$2", user, brand)
		return err
	}
	tx, err := b.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id int64
	err = tx.GetContext(ctx, &id, "SELECT id FROM brands WHERE id=$1 AND status='active' FOR SHARE", brand)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrBrandNotFound
	}
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, "INSERT INTO brand_follows(user_id,brand_id) VALUES($1,$2) ON CONFLICT DO NOTHING", user, brand)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 1 {
		_, err = tx.ExecContext(ctx, `WITH first_follow AS (
 INSERT INTO brand_first_follows(user_id,brand_id,qr_id)
 VALUES($1,$2,(SELECT qr_id FROM brand_qr_visits WHERE digest=$3 AND brand_id=$2 AND expires_at>now() FOR UPDATE))
 ON CONFLICT DO NOTHING RETURNING qr_id
 ) DELETE FROM brand_qr_visits WHERE digest=$3 AND qr_id IN (SELECT qr_id FROM first_follow)`, user, brand, digest)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (b *Brands) Directory(ctx context.Context, user, brand, offset int64, only bool, search string) ([]usecase.FollowBrand, int64, int64, error) {
	if search != "" {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
	}
	tx, err := b.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, 0, 0, err
	}
	defer tx.Rollback()
	var totals struct {
		AllCount int64
		Mine     int64
	}
	// Keep the count and page on the same predicate and snapshot. The badge
	// counts all active subscriptions, independent of the current search.
	selection := ` FROM (SELECT ` + brandColumns + ` FROM brands WHERE status='active' AND ($2::bigint=0 OR id=$2)) b
 LEFT JOIN brand_follows f ON f.brand_id=b.id AND f.user_id=$1
 WHERE (NOT $3::boolean OR f.user_id IS NOT NULL)`
	args := []any{user, brand, only}
	order := ` ORDER BY `
	if search != "" {
		// The literal fragment can use brands_name_trgm. Check the folded
		// phrase separately so repeated whitespace never changes the match.
		fragment := ""
		for _, word := range strings.Fields(search) {
			if len(word) > len(fragment) {
				fragment = word
			}
		}
		escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(fragment)
		args = append(args, "%"+escaped+"%", search)
		// Match strings.Fields even when the database locale excludes NBSP.
		const folded = `btrim(regexp_replace(lower(b.name), U&'[\0009-\000D\0020\0085\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]+', ' ', 'g'))`
		selection += ` AND lower(b.name) LIKE lower($4) ESCAPE '\'`

		selection += ` AND (strpos($5::text,' ')=0 OR strpos(` + folded + `,lower($5))>0)`
		order += `(` + folded + `=lower($5)) DESC, `
	}
	if brand == 0 {
		err = tx.GetContext(ctx, &totals, `SELECT count(*) allcount,
 (SELECT count(*) FROM brand_follows mf JOIN brands mb ON mb.id=mf.brand_id
 WHERE mf.user_id=$1 AND mb.status='active') mine`+selection, args...)
		if err != nil {
			return nil, 0, 0, err
		}
	}

	var rows []struct {
		brandRow
		Following bool
		Followers int64
	}
	order += `CASE WHEN $3 THEN f.created_at END DESC,b.id LIMIT 24 OFFSET $` + strconv.Itoa(len(args)+1)
	err = tx.SelectContext(ctx, &rows, `SELECT b.*,f.user_id IS NOT NULL AS following,
 (SELECT count(*) FROM brand_follows WHERE brand_id=b.id) AS followers`+selection+order, append(args, offset)...)
	if err != nil {
		return nil, 0, 0, err
	}
	items := make([]usecase.FollowBrand, 0, len(rows))
	for _, r := range rows {
		br, e := r.brand()
		if e != nil {
			return nil, 0, 0, e
		}
		items = append(items, usecase.FollowBrand{Brand: *br, Following: r.Following, Followers: r.Followers})
	}

	return items, totals.AllCount, totals.Mine, tx.Commit()
}
