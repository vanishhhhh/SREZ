package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"srez/internal/usecase"
)

func (t *managementTx) Codes(ctx context.Context, id, before int64) ([]usecase.QR, error) {
	rows := []usecase.QR{}
	err := t.tx.SelectContext(ctx, &rows, `SELECT q.id,q.name,q.public_code,q.active,q.visits,q.created_at,
 (SELECT count(*) FROM brand_first_follows f WHERE f.brand_id=q.brand_id AND f.qr_id=q.id) follows
 FROM brand_qr q WHERE q.brand_id=$1 AND ($2::bigint=0 OR q.id=$2) AND ($3::bigint=0 OR q.id<$3)
 ORDER BY q.id DESC LIMIT 20`, t.brandID, id, before)
	return rows, err
}
func (t *managementTx) UpdateCode(ctx context.Context, id int64, code string, c usecase.QRChange) error {
	if id == 0 {
		_, err := t.tx.ExecContext(ctx, "INSERT INTO brand_qr(brand_id,public_code,name) VALUES($1,$2,$3)", t.brandID, code, c.Name)
		return err
	}
	res, err := t.tx.ExecContext(ctx, `UPDATE brand_qr SET name=coalesce($3,name),active=coalesce($4,active),updated_at=now() WHERE brand_id=$1 AND id=$2`, t.brandID, id, c.Name, c.Active)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return usecase.ErrResourceHidden
	}
	return err
}
func (b *Brands) ResolveQR(ctx context.Context, code string, digest []byte) (int64, string, error) {
	var row struct {
		Brand int64
		Slug  string
	}
	query := `SELECT b.id brand,b.slug FROM brand_qr q JOIN brands b ON b.id=q.brand_id WHERE q.public_code=$1 AND q.active AND b.status='active'`
	args := []any{code}
	if len(digest) > 0 {
		query = `WITH hit AS (
 UPDATE brand_qr q SET visits=visits+1 FROM brands b
 WHERE q.public_code=$1 AND q.active AND b.id=q.brand_id AND b.status='active'
 RETURNING q.id,b.id brand,b.slug
 ), saved AS (
 INSERT INTO brand_qr_visits(digest,brand_id,qr_id) SELECT $2,brand,id FROM hit
 ), expired AS (
 DELETE FROM brand_qr_visits WHERE digest IN (SELECT digest FROM brand_qr_visits WHERE expires_at<=now() ORDER BY expires_at LIMIT 64)
 ) SELECT brand,slug FROM hit`
		args = append(args, digest)
	}
	err := b.db.GetContext(ctx, &row, query, args...)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	return row.Brand, row.Slug, err
}
