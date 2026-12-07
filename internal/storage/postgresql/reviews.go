package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
	"srez/internal/usecase"
)

type Reviews struct{ db *sqlx.DB }

func NewReviews(db *sqlx.DB) *Reviews { return &Reviews{db} }

const visibleReviewProduct = `EXISTS(SELECT 1 FROM products p JOIN brands b ON b.id=p.brand_id WHERE p.id=$1 AND p.status='published' AND b.status='active')`
const eligibleReviewPurchase = `EXISTS(SELECT 1 FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.user_id=$2 AND i.product_id=$1 AND o.status='paid' AND o.paid_at IS NOT NULL)`
const reviewSelect = `SELECT r.id,r.product_id,r.rating,r.body,r.created_at,r.updated_at,u.id AS "author.author_id",u.display_name AS "author.display_name" FROM product_reviews r JOIN users u ON u.id=r.user_id `

func (s *Reviews) ListReviews(ctx context.Context, p int64, sort string, page, limit int) (*usecase.ReviewPage, error) {
	tx, e := s.db.BeginTxx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	var visible bool
	if e = tx.GetContext(ctx, &visible, `SELECT `+visibleReviewProduct, p); e != nil {
		return nil, e
	}
	if !visible {
		return nil, usecase.ErrReviewNotFound
	}
	out := &usecase.ReviewPage{Reviews: []usecase.Review{}, RatingDistribution: map[string]int64{"1": 0, "2": 0, "3": 0, "4": 0, "5": 0}, Page: page, Limit: limit}
	var rows []struct {
		Rating int   `db:"rating"`
		Count  int64 `db:"count"`
	}
	if e = tx.SelectContext(ctx, &rows, `SELECT rating,count(*) AS count FROM product_reviews WHERE product_id=$1 GROUP BY rating`, p); e != nil {
		return nil, e
	}
	var sum int64
	for _, v := range rows {
		out.RatingDistribution[fmt.Sprint(v.Rating)] = v.Count
		out.ReviewCount += v.Count
		sum += int64(v.Rating) * v.Count
	}
	if out.ReviewCount > 0 {
		out.AverageRating = float64(sum) / float64(out.ReviewCount)
	}
	orders := map[string]string{"newest": "r.created_at DESC,r.id DESC", "oldest": "r.created_at ASC,r.id ASC", "rating_high": "r.rating DESC,r.created_at DESC,r.id DESC", "rating_low": "r.rating ASC,r.created_at DESC,r.id DESC"}
	if e = tx.SelectContext(ctx, &out.Reviews, reviewSelect+` WHERE r.product_id=$1 ORDER BY `+orders[sort]+` LIMIT $2 OFFSET $3`, p, limit, (page-1)*limit); e != nil {
		return nil, e
	}
	if e = tx.Commit(); e != nil {
		return nil, e
	}
	return out, nil
}
func (s *Reviews) MyReview(ctx context.Context, p, u int64) (*usecase.Review, bool, error) {
	var visible, eligible bool
	if e := s.db.QueryRowxContext(ctx, `SELECT `+visibleReviewProduct+`,`+eligibleReviewPurchase, p, u).Scan(&visible, &eligible); e != nil {
		return nil, false, e
	}
	if !visible {
		return nil, false, usecase.ErrReviewNotFound
	}
	var review usecase.Review
	e := s.db.GetContext(ctx, &review, reviewSelect+` WHERE r.product_id=$1 AND r.user_id=$2`, p, u)
	if errors.Is(e, sql.ErrNoRows) {
		return nil, eligible, nil
	}
	if e != nil {
		return nil, false, e
	}
	return &review, false, nil
}
func (s *Reviews) WriteReview(ctx context.Context, p, u int64, method string, rating int, body string) (*usecase.Review, error) {
	if err := s.reserveReviewAttempt(ctx, u); err != nil {
		return nil, err
	}
	tx, e := s.db.BeginTxx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	var userID int64
	if e = tx.GetContext(ctx, &userID, `SELECT id FROM users WHERE id=$1 FOR UPDATE`, u); e != nil {
		return nil, e
	}
	var visible, eligible bool
	if e = tx.QueryRowxContext(ctx, `SELECT `+visibleReviewProduct+`,`+eligibleReviewPurchase, p, u).Scan(&visible, &eligible); e != nil {
		return nil, e
	}
	if !visible {
		return nil, usecase.ErrReviewNotFound
	}
	if method == "create" && !eligible {
		return nil, usecase.ErrReviewForbidden
	}
	var result sql.Result
	switch method {
	case "create":
		result, e = tx.ExecContext(ctx, `INSERT INTO product_reviews(product_id,user_id,rating,body) VALUES($1,$2,$3,$4)`, p, u, rating, body)
	case "update":
		result, e = tx.ExecContext(ctx, `UPDATE product_reviews SET rating=$3,body=$4,updated_at=clock_timestamp() WHERE product_id=$1 AND user_id=$2`, p, u, rating, body)
	case "delete":
		result, e = tx.ExecContext(ctx, `DELETE FROM product_reviews WHERE product_id=$1 AND user_id=$2`, p, u)
	default:
		return nil, usecase.ErrReviewInvalid
	}
	if e != nil {
		var pe *pq.Error
		if errors.As(e, &pe) && pe.Code == "23505" {
			return nil, usecase.ErrReviewExists
		}
		return nil, e
	}
	n, e := result.RowsAffected()
	if e != nil {
		return nil, e
	}
	if n != 1 {
		return nil, usecase.ErrReviewNotFound
	}
	var review *usecase.Review
	if method != "delete" {
		review = &usecase.Review{}
		if e = tx.GetContext(ctx, review, reviewSelect+` WHERE r.product_id=$1 AND r.user_id=$2`, p, u); e != nil {
			return nil, e
		}
	}
	if e = tx.Commit(); e != nil {
		return nil, e
	}
	return review, nil
}

// Persist the attempt separately so rejected writes consume the same quota.
func (s *Reviews) reserveReviewAttempt(ctx context.Context, userID int64) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id int64
	if err = tx.GetContext(ctx, &id, `SELECT id FROM users WHERE id=$1 FOR UPDATE`, userID); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM review_write_events WHERE user_id=$1 AND created_at<=clock_timestamp()-interval '1 minute'`, userID); err != nil {
		return err
	}
	var count int
	if err = tx.GetContext(ctx, &count, `SELECT count(*) FROM review_write_events WHERE user_id=$1`, userID); err != nil {
		return err
	}
	if count >= 10 {
		return usecase.ErrReviewRate
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO review_write_events(user_id) VALUES($1)`, userID); err != nil {
		return err
	}
	return tx.Commit()
}
