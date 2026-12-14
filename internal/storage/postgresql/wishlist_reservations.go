package postgresql

import (
	"context"
	"database/sql"
	"errors"

	"srez/internal/usecase"
)

func (s *Wishlists) SetGiftReservation(ctx context.Context, hash []byte, viewer, item int64, reserve bool, variant *int64) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Use the same wishlist lock as removal, variant edits, and link revocation.
	var list int64
	err = tx.GetContext(ctx, &list, `SELECT id FROM wishlists
 WHERE share_token_hash=$1 AND visibility='public' AND owner_user_id<>$2 FOR UPDATE`, hash, viewer)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrResourceHidden
	}
	if err != nil {
		return err
	}
	var product int64
	err = tx.GetContext(ctx, &product, `SELECT product_id FROM wishlist_items WHERE id=$1 AND wishlist_id=$2`, item, list)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrResourceHidden
	}
	if err != nil {
		return err
	}
	if reserve {
		if err = lockWishlistProduct(ctx, tx, product, nil); err != nil {
			return err
		}
	}
	// Take the item lock only after the catalog locks so cascades can finish first.
	var unchanged bool
	err = tx.GetContext(ctx, &unchanged, `SELECT product_variant_id IS NOT DISTINCT FROM $3
 FROM wishlist_items WHERE id=$1 AND wishlist_id=$2 FOR UPDATE`, item, list, variant)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrResourceHidden
	}
	if err != nil {
		return err
	}
	if reserve {
		if !unchanged {
			return usecase.ErrGiftSelectionChanged
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO wishlist_gift_reservations(item_id,reserved_by)
 VALUES($1,$2) ON CONFLICT (item_id) DO NOTHING`, item, viewer); err != nil {
			return err
		}
		var mine bool
		if err = tx.GetContext(ctx, &mine, `SELECT reserved_by=$2 FROM wishlist_gift_reservations WHERE item_id=$1`, item, viewer); err != nil {
			return err
		}
		if !mine {
			return usecase.ErrGiftReserved
		}
	} else if err = changedRow(tx.ExecContext(ctx, `DELETE FROM wishlist_gift_reservations WHERE item_id=$1 AND reserved_by=$2`, item, viewer)); err != nil {
		return err
	}
	return tx.Commit()
}
