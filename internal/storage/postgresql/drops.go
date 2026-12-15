package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/usecase"
)

var _ usecase.DropTx = (*managementTx)(nil)

func (t *managementTx) DropTime(ctx context.Context) (time.Time, error) {
	var now time.Time
	err := t.tx.GetContext(ctx, &now, "SELECT clock_timestamp()")
	return now.UTC(), err
}

func (m *Management) DueDrops(ctx context.Context, after int64) ([]usecase.DueDrop, error) {
	var keys []usecase.DueDrop
	err := m.db.SelectContext(ctx, &keys, `SELECT id,brand_id FROM drops WHERE status='scheduled' AND release_at<=statement_timestamp() AND COALESCE(next_attempt_at,release_at)<=statement_timestamp() AND id>$1 ORDER BY id LIMIT 32`, after)
	return keys, err
}

type dropRow struct {
	entities.Drop
	Products pq.Int64Array
}

const dropColumns = `SELECT id,brand_id,title,description,slug,use_banner,release_at,status,version,released_at,last_error,next_attempt_at,attempt_count,cover_media_id,
 ARRAY(SELECT product_id FROM drop_products WHERE drop_id=d.id ORDER BY position) products FROM drops d WHERE brand_id=$1`

func (t *managementTx) LoadDrop(ctx context.Context, id int64) (entities.Drop, error) {
	var row dropRow
	err := t.tx.GetContext(ctx, &row, dropColumns+" AND id=$2 FOR UPDATE", t.brandID, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	row.ProductIDs = row.Products
	return row.Drop, err
}
func (t *managementTx) BrandDrops(ctx context.Context, q usecase.DropQuery) ([]entities.Drop, error) {
	var rows []dropRow
	err := t.tx.SelectContext(ctx, &rows, dropColumns+` AND ($2='' OR status=$2) ORDER BY release_at,id LIMIT $3 OFFSET $4`, t.brandID, q.Status, q.Limit, q.Offset)
	if err != nil {
		return nil, err
	}
	items := make([]entities.Drop, 0, len(rows))
	for _, r := range rows {
		r.ProductIDs = r.Products
		items = append(items, r.Drop)
	}
	return items, nil
}
func (t *managementTx) SaveDrop(ctx context.Context, d *entities.Drop, names []string) error {
	if d.BrandID != t.brandID {
		return usecase.ErrResourceHidden
	}
	args := []any{t.brandID, d.Title, d.Description, d.Slug, d.UseBanner, d.ReleaseAt, d.Status, d.ReleasedAt}
	query := `INSERT INTO drops(brand_id,title,description,slug,use_banner,release_at,status,released_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`
	if d.ID != 0 {
		query = `UPDATE drops SET title=$2,description=$3,slug=$4,use_banner=$5,release_at=$6,status=$7,released_at=CASE WHEN $7='released' THEN clock_timestamp() ELSE $8 END,version=version+1,updated_at=clock_timestamp()
 WHERE brand_id=$1 AND id=$9 AND version=$10 AND ($7<>'scheduled' OR $6>clock_timestamp()) AND ($7<>'released' OR release_at<=clock_timestamp())`
		args = append(args, d.ID, d.Version)
	}
	err := t.tx.QueryRowxContext(ctx, query+" RETURNING id,version,released_at,last_error,next_attempt_at,attempt_count", args...).Scan(&d.ID, &d.Version, &d.ReleasedAt, &d.LastError, &d.NextAttemptAt, &d.Attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrConflict
	}
	if err != nil {
		return err
	}
	if names != nil {
		if _, err = t.tx.ExecContext(ctx, "DELETE FROM drop_products WHERE drop_id=$1 AND brand_id=$2", d.ID, t.brandID); err != nil {
			return err
		}
		_, err = t.tx.ExecContext(ctx, `INSERT INTO drop_products(drop_id,brand_id,status,product_id,preview_name,position,preview_media_id,preview_url)
 SELECT $1,$2,$3,pid,name,pos,img.media_id,img.url
 FROM unnest($4::bigint[],$5::text[]) WITH ORDINALITY AS p(pid,name,pos)
 LEFT JOIN LATERAL (SELECT i.media_id,i.url FROM product_colors c JOIN product_color_images i ON i.product_color_id=c.id
 WHERE c.product_id=p.pid AND $3='scheduled' ORDER BY c.id,i.position LIMIT 1) img ON true`, d.ID, t.brandID, d.Status, pq.Array(d.ProductIDs), pq.Array(names))
		if err != nil {
			return err
		}
	}
	// Cascades and teaser writes may themselves have waited for locks.
	if d.Status == "scheduled" {
		now, e := t.DropTime(ctx)
		if e != nil {
			return e
		}
		if !d.ReleaseAt.After(now) {
			return usecase.ErrConflict
		}
	}
	return nil
}
func (m *Management) PublicDrops(ctx context.Context, q usecase.DropQuery) ([]usecase.PublicDrop, error) {
	var rows []struct {
		usecase.PublicDrop
		Preview pq.StringArray
		Images  pq.StringArray
	}
	tx, err := m.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	err = tx.SelectContext(ctx, &rows, `SELECT b.name AS brand_name,b.slug AS brand_slug,
 COALESCE('/media/assets/'||b.logo_media_id||'/content',b.logo_url,'') AS logo,statement_timestamp() AS server_time,d.id,d.brand_id,d.title,d.description,d.slug,d.release_at,d.released_at,d.status,
 COALESCE('/media/assets/'||d.cover_media_id||'/content',
 CASE WHEN d.use_banner THEN '/media/assets/'||b.banner_media_id||'/content' END,'') AS cover,
 ARRAY(SELECT COALESCE('/media/assets/'||dp.preview_media_id||'/content',dp.preview_url,'')
 FROM drop_products dp WHERE dp.drop_id=d.id AND dp.status='scheduled' ORDER BY dp.position) images,
 ARRAY(SELECT CASE WHEN d.status='scheduled' THEN dp.preview_name ELSE p.name END
 FROM drop_products dp JOIN products p ON p.id=dp.product_id AND p.brand_id=d.brand_id
 WHERE dp.drop_id=d.id AND (d.status='scheduled' OR p.status='published') ORDER BY dp.position) preview
 FROM drops d JOIN brands b ON b.id=d.brand_id WHERE b.status='active' AND (d.status IN ('scheduled','released') OR (d.status='archived' AND ($3<>'' OR ($1='archived' AND $2::bigint>0))))
 AND ($1='' OR d.status=$1) AND ($2::bigint=0 OR d.brand_id=$2) AND ($3='' OR d.slug=$3)
 AND ($4::bigint=0 OR EXISTS(SELECT FROM brand_follows WHERE user_id=$4 AND brand_id=d.brand_id))
 ORDER BY (d.status='scheduled') DESC, d.released_at DESC NULLS FIRST,d.release_at,d.id LIMIT $5 OFFSET $6`, q.Status, q.BrandID, q.Slug, q.FollowingUser, q.Limit, q.Offset)
	if err != nil {
		return nil, err
	}
	items := make([]usecase.PublicDrop, 0, len(rows))
	for _, row := range rows {
		row.Names = row.Preview
		if row.Status == "scheduled" {
			for i, name := range row.Names {
				row.Teasers = append(row.Teasers, usecase.DropTeaser{Name: name, Position: i + 1, Image: row.Images[i]})
			}
		} else if q.Slug != "" {
			var products []productCardRow
			if err = tx.SelectContext(ctx, &products, "SELECT "+productColumns+", b.name AS brand_name,b.slug AS brand_slug"+publicProducts+
				` AND p.id IN (SELECT product_id FROM drop_products WHERE drop_id=$1)
 ORDER BY (SELECT position FROM drop_products WHERE drop_id=$1 AND product_id=p.id)`, row.ID); err != nil {
				return nil, err
			}
			page := new(usecase.ProductPage)
			if err = loadCards(ctx, tx, page, products); err != nil {
				return nil, err
			}
			row.Cards = page.Items
		}
		items = append(items, row.PublicDrop)
	}
	return items, tx.Commit()
}

func (t *managementTx) DropCandidates(ctx context.Context, id int64, q usecase.DropSelection) ([]usecase.DropCandidate, error) {
	rows := []usecase.DropCandidate{}
	err := t.tx.SelectContext(ctx, &rows, `WITH candidates AS (
 SELECT p.id,p.name,p.status, EXISTS(SELECT FROM drop_products dp WHERE dp.drop_id=$2 AND dp.product_id=p.id) AS selected,
 CASE WHEN p.status<>'draft' THEN p.status
 WHEN e.product_id IS NULL THEN 'publication_history_unverified'
 WHEN r.drop_id IS NOT NULL AND r.drop_id<>$2 THEN 'reserved'
 ELSE '' END AS reason
 FROM products p LEFT JOIN drop_eligible_products e ON e.product_id=p.id
 LEFT JOIN drop_products r ON r.reserved_id=p.id
 WHERE p.brand_id=$1 AND strpos(lower(p.name),lower($3))>0)
 SELECT *,reason='' AS eligible FROM candidates WHERE NOT $4 OR reason='' ORDER BY id LIMIT $5 OFFSET $6`, t.brandID, id, q.Search, q.EligibleOnly, q.Limit+1, q.Offset)
	return rows, err
}
