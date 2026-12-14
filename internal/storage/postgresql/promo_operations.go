package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"

	"github.com/jmoiron/sqlx"
	"srez/internal/usecase"
)

func (t *cartTx) PromoOperation(ctx context.Context, actor int64, action, key string) (usecase.PromoOperation, error) {
	return promoOperation(ctx, t.tx, actor, 0, action, key)
}

func (t *managementTx) PromoOperation(ctx context.Context, actor int64, action, key string) (usecase.PromoOperation, error) {
	return promoOperation(ctx, t.tx, actor, t.brandID, action, key)
}

// Writes run under the existing buyer or brand transaction lock. Execution and
// withdrawal therefore cannot race, even when the executing HTTP response is lost.
func promoOperation(ctx context.Context, tx *sqlx.Tx, actor, brand int64, action, key string) (out usecase.PromoOperation, err error) {
	err = tx.GetContext(ctx, &out.Key, `SELECT request_key FROM promocode_operation_slots
 WHERE actor_id=$1 AND brand_scope=$2`, actor, brand)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return
	}
	switch action {
	case "begin":
		if out.Key != "" {
			return out, usecase.ErrConflict
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO promocode_operation_slots VALUES($1,$2,$3)`, actor, brand, key)
		return usecase.PromoOperation{Key: key}, err
	case "execute":
		if out.Key != key && (out.Key != "" || strings.HasPrefix(key, "srez-op:")) {
			return out, usecase.ErrConflict
		}
		return out, nil
	case "clear", "ack", "read":
		if out.Key == "" {
			if action == "clear" || action == "ack" {
				return out, usecase.ErrConflict
			}
			return out, nil
		}
	default:
		return out, usecase.ErrConflict
	}
	if brand == 0 {
		err = tx.GetContext(ctx, &out.ResultID, `SELECT order_id FROM promocode_checkout_requests
 WHERE buyer_id=$1 AND request_key=$2`, actor, out.Key)
	} else {
		err = tx.GetContext(ctx, &out.ResultID, `SELECT promocode_id FROM promocode_create_requests
 WHERE actor_id=$1 AND brand_id=$2 AND request_key=$3`, actor, brand, out.Key)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return
	}
	if action == "clear" || action == "ack" {
		expectedKey, expectedID, _ := strings.Cut(key, "/")
		if expectedKey != out.Key || (action == "clear" && out.ResultID != 0) ||
			(action == "ack" && (out.ResultID == 0 || expectedID != strconv.FormatInt(out.ResultID, 10))) {
			return out, usecase.ErrConflict
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM promocode_operation_slots WHERE actor_id=$1 AND brand_scope=$2`, actor, brand)
		return
	}
	return out, nil
}
