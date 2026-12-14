package postgresql

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/usecase"
)

// A read-only snapshot keeps authorization, brand status and product
// selection consistent without competing with catalog writers for row locks.
func (s *Management) WithinPromoRead(ctx context.Context, actor, brand int64, fn func(usecase.ManagementTx, entities.BrandStatus, time.Time) error) error {
	tx, err := s.db.BeginTxx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var row struct {
		Status entities.BrandStatus `db:"status"`
		Now    time.Time            `db:"as_of"`
	}
	err = tx.GetContext(ctx, &row, `SELECT b.status, statement_timestamp() AS as_of
 FROM brands b JOIN brand_memberships m ON m.brand_id=b.id
 WHERE b.id=$1 AND m.user_id=$2 AND m.status='active'`, brand, actor)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrResourceHidden
	}
	if err != nil {
		return err
	}
	if err := fn(&promoReader{managementTx{tx, brand}}, row.Status, row.Now.UTC()); err != nil {
		return err
	}
	return tx.Commit()
}

type promoReader struct{ managementTx }

func (t *promoReader) Membership(ctx context.Context, actor int64) (*entities.BrandMembership, error) {
	return t.readMembership(ctx, actor, "")
}

type promoRow struct {
	ID         int64         `db:"id"`
	BrandID    int64         `db:"brand_id"`
	CreatedBy  int64         `db:"created_by"`
	Code       string        `db:"code"`
	Name       string        `db:"name"`
	Kind       string        `db:"discount_kind"`
	Value      int64         `db:"discount_value"`
	Scope      string        `db:"scope"`
	Products   pq.Int64Array `db:"product_ids"`
	StartsAt   time.Time     `db:"starts_at"`
	EndsAt     time.Time     `db:"ends_at"`
	TotalLimit *int64        `db:"total_limit"`
	BuyerLimit *int64        `db:"buyer_limit"`
	Minimum    int64         `db:"min_eligible_kopecks"`
	FirstOnly  bool          `db:"first_purchase_only"`
	Enabled    bool          `db:"enabled"`
	Revision   int64         `db:"revision"`
	LockedAt   *time.Time    `db:"terms_locked_at"`
	CreatedAt  time.Time     `db:"created_at"`
	UpdatedAt  time.Time     `db:"updated_at"`
}

const promoProjection = `p.*, ARRAY(SELECT product_id FROM promocode_products pp
 WHERE pp.promocode_id=p.id AND pp.brand_id=p.brand_id ORDER BY product_id) AS product_ids`

func (r promoRow) campaign() entities.Promocode {
	if r.LockedAt != nil {
		at := r.LockedAt.UTC()
		r.LockedAt = &at
	}
	return entities.Promocode{
		ID: r.ID, BrandID: r.BrandID, CreatedBy: r.CreatedBy, Code: r.Code, Name: r.Name, Enabled: r.Enabled,
		Revision: r.Revision, TermsLockedAt: r.LockedAt, CreatedAt: r.CreatedAt.UTC(), UpdatedAt: r.UpdatedAt.UTC(),
		Terms: entities.PromoTerms{Kind: r.Kind, Value: r.Value, Scope: r.Scope, ProductIDs: r.Products,
			StartsAt: r.StartsAt.UTC(), EndsAt: r.EndsAt.UTC(), TotalLimit: r.TotalLimit, BuyerLimit: r.BuyerLimit,
			MinEligibleKopecks: r.Minimum, FirstPurchaseOnly: r.FirstOnly},
	}
}

func (t *managementTx) PromoNow(ctx context.Context) (time.Time, error) {
	var now time.Time
	err := t.tx.GetContext(ctx, &now, `SELECT clock_timestamp()`)
	return now.UTC(), err
}

func (t *managementTx) Promo(ctx context.Context, id int64) (entities.Promocode, error) {
	var row promoRow
	err := t.tx.GetContext(ctx, &row, `SELECT `+promoProjection+` FROM promocodes p WHERE p.brand_id=$1 AND p.id=$2`, t.brandID, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	return row.campaign(), err
}

func (t *managementTx) ListPromos(ctx context.Context, q usecase.PromoQuery, brand entities.BrandStatus, now time.Time) ([]entities.Promocode, error) {
	var rows []promoRow
	err := t.tx.SelectContext(ctx, &rows, `SELECT `+promoProjection+`
 FROM promocodes p WHERE p.brand_id=$1 AND ($2::bigint=0 OR p.id<$2)
 AND ($3='' OR strpos(lower(p.code),lower($3))>0 OR strpos(lower(p.name),lower($3))>0)
 AND ($4='' OR p.scope=$4)
 AND ($5='' OR $5=CASE
  WHEN NOT p.enabled OR NOT $6::boolean THEN 'disabled'
  WHEN p.ends_at<=$7 THEN 'expired'
  WHEN p.starts_at>$7 THEN 'scheduled'
  ELSE 'active' END)
 ORDER BY p.id DESC LIMIT $8`, t.brandID, q.BeforeID, q.Search, q.Scope, q.Status, brand == entities.BrandActive, now, q.Limit+1)
	if err != nil {
		return nil, err
	}
	result := make([]entities.Promocode, 0, len(rows))
	for _, row := range rows {
		result = append(result, row.campaign())
	}
	return result, nil
}

func (t *managementTx) PromoCount(ctx context.Context) (int, error) {
	var count int
	err := t.tx.GetContext(ctx, &count, `SELECT count(*) FROM promocodes WHERE brand_id=$1`, t.brandID)
	return count, err
}

func (t *managementTx) OwnPromoProducts(ctx context.Context, ids []int64) (bool, error) {
	if len(ids) == 0 {
		return true, nil
	}
	var owned []int64
	err := t.tx.SelectContext(ctx, &owned, `SELECT id FROM products
 WHERE brand_id=$1 AND id=ANY($2) ORDER BY id FOR KEY SHARE`, t.brandID, pq.Array(ids))
	return len(owned) == len(ids), err
}

func (t *managementTx) PromoCreateRequest(ctx context.Context, actor int64, key string) (int64, []byte, error) {
	var row struct {
		ID   int64  `db:"promocode_id"`
		Hash []byte `db:"request_hash"`
	}
	err := t.tx.GetContext(ctx, &row, `SELECT promocode_id,request_hash FROM promocode_create_requests
 WHERE brand_id=$1 AND actor_id=$2 AND request_key=$3`, t.brandID, actor, key)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil, nil
	}
	return row.ID, row.Hash, err
}

// A request takes its brand budget before its actor budget. If the actor
// budget is exhausted the caller rolls back, including the brand charge.
func (t *managementTx) ReservePromoCreate(ctx context.Context, actor int64, now, until time.Time, brandLimit, actorLimit int) (int64, error) {
	retry, err := t.reservePromoCreate(ctx, "brand", t.brandID, now, until, brandLimit)
	if err != nil || retry > 0 {
		return retry, err
	}
	return t.reservePromoCreate(ctx, "actor", actor, now, until, actorLimit)
}

func (t *managementTx) reservePromoCreate(ctx context.Context, scope string, subject int64, now, until time.Time, maxAttempts int) (int64, error) {
	var attempts int
	err := t.tx.GetContext(ctx, &attempts, `INSERT INTO promocode_create_budgets AS b (scope,subject_id,window_ends_at,attempts)
 VALUES($1,$2,$4,1) ON CONFLICT (scope,subject_id) DO UPDATE SET
 window_ends_at=CASE WHEN b.window_ends_at<=$3 THEN EXCLUDED.window_ends_at ELSE b.window_ends_at END,
 attempts=CASE WHEN b.window_ends_at<=$3 THEN 1 ELSE b.attempts+1 END
 WHERE b.window_ends_at<=$3 OR b.attempts<$5 RETURNING attempts`, scope, subject, now, until, maxAttempts)
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	var retry int64
	err = t.tx.GetContext(ctx, &retry, `SELECT GREATEST(1,ceil(extract(epoch FROM window_ends_at-$3::timestamptz)))::bigint
 FROM promocode_create_budgets WHERE scope=$1 AND subject_id=$2`, scope, subject, now)
	return retry, err
}

func (t *managementTx) InsertPromo(ctx context.Context, p entities.Promocode) (int64, error) {
	var id int64
	terms := p.Terms
	err := t.tx.GetContext(ctx, &id, `INSERT INTO promocodes (brand_id,created_by,code,name,discount_kind,discount_value,
 scope,starts_at,ends_at,total_limit,buyer_limit,min_eligible_kopecks,first_purchase_only,created_at,updated_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
 ON CONFLICT ON CONSTRAINT promocodes_code_unique DO NOTHING RETURNING id`,
		t.brandID, p.CreatedBy, p.Code, p.Name, terms.Kind, terms.Value, terms.Scope, terms.StartsAt,
		terms.EndsAt, terms.TotalLimit, terms.BuyerLimit, terms.MinEligibleKopecks, terms.FirstPurchaseOnly, p.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, usecase.ErrPromoCodeUnavailable
	}
	if err != nil {
		return 0, err
	}
	return id, t.insertPromoProducts(ctx, id, terms.ProductIDs)
}

func (t *managementTx) insertPromoProducts(ctx context.Context, id int64, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	_, err := t.tx.ExecContext(ctx, `INSERT INTO promocode_products (promocode_id,brand_id,product_id)
 SELECT $1,$2,product_id FROM unnest($3::bigint[]) AS products(product_id)`, id, t.brandID, pq.Array(ids))
	return err
}

func (t *managementTx) SavePromo(ctx context.Context, p entities.Promocode, replaceProducts bool) error {
	if replaceProducts {
		if _, err := t.tx.ExecContext(ctx, `DELETE FROM promocode_products WHERE brand_id=$1 AND promocode_id=$2`, t.brandID, p.ID); err != nil {
			return err
		}
	}
	terms := p.Terms
	err := changedRow(t.tx.ExecContext(ctx, `UPDATE promocodes SET name=$4,discount_kind=$5,discount_value=$6,scope=$7,
 starts_at=$8,ends_at=$9,total_limit=$10,buyer_limit=$11,min_eligible_kopecks=$12,first_purchase_only=$13,
 enabled=$14,revision=$3,updated_at=$15 WHERE brand_id=$1 AND id=$2 AND revision=$3-1`,
		t.brandID, p.ID, p.Revision, p.Name, terms.Kind, terms.Value, terms.Scope, terms.StartsAt, terms.EndsAt,
		terms.TotalLimit, terms.BuyerLimit, terms.MinEligibleKopecks, terms.FirstPurchaseOnly, p.Enabled, p.UpdatedAt))
	if err != nil || !replaceProducts {
		return err
	}
	return t.insertPromoProducts(ctx, p.ID, terms.ProductIDs)
}

func (t *managementTx) RecordPromoCreateRequest(ctx context.Context, actor int64, key string, hash [32]byte, id int64) error {
	_, err := t.tx.ExecContext(ctx, `INSERT INTO promocode_create_requests (brand_id,actor_id,request_key,request_hash,promocode_id)
 VALUES($1,$2,$3,$4,$5)`, t.brandID, actor, key, hash[:], id)
	return err
}

func (t *managementTx) AuditPromo(ctx context.Context, actor int64, action string, before *entities.Promocode, after entities.Promocode) error {
	var previous any
	if before != nil {
		body, err := json.Marshal(before)
		if err != nil {
			return err
		}
		previous = string(body)
	}
	body, err := json.Marshal(after)
	if err != nil {
		return err
	}
	_, err = t.tx.ExecContext(ctx, `INSERT INTO promocode_audit (promocode_id,brand_id,revision,actor_id,action,before_state,after_state)
 VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`, after.ID, t.brandID, after.Revision, actor, action, previous, string(body))
	return err
}
