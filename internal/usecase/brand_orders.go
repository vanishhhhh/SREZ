package usecase

import (
	"context"
	"encoding/base64"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"srez/internal/entities"
)

type BrandOrderQuery struct {
	Limit                           int
	Number                          int64
	Search, Lifecycle, PaymentState string
	From, Until                     *time.Time
	Cursor                          string
	AfterID                         int64
}

type BrandOrder struct {
	ID           int64      `db:"id" json:"id"`
	CreatedAt    time.Time  `db:"created_at" json:"created_at"`
	Total        int64      `db:"total_kopecks" json:"total_kopecks"`
	Discount     int64      `db:"discount_kopecks" json:"-"`
	PromoCode    string     `db:"promo_code" json:"-"`
	Lifecycle    string     `db:"lifecycle" json:"lifecycle"`
	PaymentState string     `db:"payment_state" json:"payment_state"`
	Sandbox      bool       `db:"sandbox" json:"sandbox"`
	CancelledAt  *time.Time `db:"cancelled_at" json:"cancelled_at,omitempty"`
	ExpiredAt    *time.Time `db:"expired_at" json:"expired_at,omitempty"`
	PaidAt       *time.Time `db:"paid_at" json:"paid_recorded_at,omitempty"`
}

type BrandOrderItem struct {
	ID        int64   `db:"id" json:"id"`
	Name      string  `db:"product_name" json:"product_name"`
	Color     string  `db:"color" json:"color"`
	Size      string  `db:"size" json:"size"`
	Quantity  int64   `db:"quantity" json:"quantity"`
	UnitPrice int64   `db:"unit_price_kopecks" json:"unit_price_kopecks"`
	Subtotal  int64   `db:"subtotal_kopecks" json:"subtotal_kopecks"`
	Discount  int64   `db:"discount_kopecks" json:"-"`
	ImageURL  *string `db:"image_url" json:"image_url,omitempty"`
}

func (m *Management) BrandOrders(ctx context.Context, uid, brand int64, q BrandOrderQuery) (orders []BrandOrder, cursor string, err error) {
	if q.Limit < 1 || q.Limit > 50 || q.Number < 0 || len(q.Search) > 160 || (q.From != nil && q.Until != nil && !q.From.Before(*q.Until)) {
		return nil, "", entities.ErrInvalidValue
	}
	if q.Cursor != "" {
		if len(q.Cursor) > 64 {
			return nil, "", entities.ErrInvalidValue
		}
		raw, e := base64.RawURLEncoding.DecodeString(q.Cursor)
		scope, anchor, ok := strings.Cut(string(raw), ":")
		q.AfterID, err = strconv.ParseInt(anchor, 10, 64)
		if e != nil || err != nil || !ok || scope != strconv.FormatInt(brand, 10) || q.AfterID <= 0 {
			return nil, "", entities.ErrInvalidValue
		}
	}
	err = m.brand(ctx, uid, brand, ordersRead, func(tx ManagementTx, _ *entities.Brand) error {
		orders, err = tx.ListBrandOrders(ctx, q)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(orders, func(order BrandOrder) bool { return order.PromoCode != "" }) {
			canRead, err := promoOrderAttribution(ctx, tx, uid)
			if err != nil {
				return err
			}
			if !canRead {
				for i := range orders {
					orders[i].PromoCode = ""
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	if len(orders) > q.Limit {
		orders = orders[:q.Limit]
		cursor = base64.RawURLEncoding.EncodeToString(fmt.Appendf(nil, "%d:%d", brand, orders[len(orders)-1].ID))
	}
	return orders, cursor, nil
}

func (m *Management) BrandOrder(ctx context.Context, uid, brand, id, afterItem int64) (order BrandOrder, items []BrandOrderItem, err error) {
	err = m.brand(ctx, uid, brand, ordersRead, func(tx ManagementTx, _ *entities.Brand) error {
		order, items, err = tx.ReadBrandOrder(ctx, id, afterItem)
		if err != nil {
			return err
		}
		if order.PromoCode != "" {
			canRead, err := promoOrderAttribution(ctx, tx, uid)
			if err != nil {
				return err
			}
			if !canRead {
				order.PromoCode = ""
			}
		}
		return nil
	})
	return
}

func promoOrderAttribution(ctx context.Context, tx ManagementTx, uid int64) (bool, error) {
	member, err := tx.Membership(ctx, uid)
	if err != nil || member == nil {
		return false, err
	}
	return slices.Contains(BrandPermissions(member.Role(), member.Grants()), promocodesManage), nil
}
