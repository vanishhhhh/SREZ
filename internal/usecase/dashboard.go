package usecase

import (
	"context"
	"slices"
	"time"

	"srez/internal/entities"
)

type DashboardRange struct{ From, Until time.Time }

func ParseDashboardRange(from, until string, now time.Time) (DashboardRange, error) {
	const layout = "2006-01-02"
	if from == "" && until == "" {
		end := now.UTC().Truncate(24*time.Hour).AddDate(0, 0, 1)
		return DashboardRange{end.AddDate(0, 0, -30), end}, nil
	}
	start, err := time.Parse(layout, from)
	if err != nil {
		return DashboardRange{}, entities.ErrInvalidValue
	}
	end, err := time.Parse(layout, until)
	if err != nil || !end.After(start) || end.Sub(start) > 90*24*time.Hour {
		return DashboardRange{}, entities.ErrInvalidValue
	}
	return DashboardRange{start, end}, nil
}

type Dashboard struct {
	From        string               `json:"from"`
	Until       string               `json:"until"`
	Finance     *DashboardFinance    `json:"finance,omitempty"`
	Catalog     *DashboardCatalog    `json:"catalog,omitempty"`
	Inventory   *DashboardInventory  `json:"inventory,omitempty"`
	Fulfillment *[]DashboardWorkload `json:"fulfillment,omitempty"`
}

type DashboardFinance struct {
	Commercial *DashboardSales `json:"commercial"`
	Demo       DashboardSales  `json:"demo"`
}
type DashboardSales struct {
	Orders                  int64          `json:"orders"`
	Paid                    int64          `json:"paid"`
	DiscountKopecks         string         `db:"discount_kopecks" json:"discount_kopecks"`
	NetKopecks              string         `db:"net_kopecks" json:"net_kopecks"`
	GrossKopecks            string         `json:"gross_kopecks"`
	UnallocatedRefundOrders int64          `json:"unallocated_refund_orders"`
	Trend                   []DashboardDay `json:"trend"`
}
type DashboardDay struct {
	Day                     string `db:"day" json:"day"`
	Orders                  int64  `db:"orders" json:"orders"`
	Paid                    int64  `db:"paid" json:"paid"`
	DiscountKopecks         string `db:"discount_kopecks" json:"discount_kopecks"`
	NetKopecks              string `db:"net_kopecks" json:"net_kopecks"`
	GrossKopecks            string `db:"gross_kopecks" json:"gross_kopecks"`
	UnallocatedRefundOrders int64  `db:"unallocated_refund_orders" json:"-"`
}
type DashboardCatalog struct {
	Followers int64 `db:"followers" json:"followers"`
	Published int64 `db:"published" json:"published"`
	Draft     int64 `db:"draft" json:"draft"`
	Hidden    int64 `db:"hidden" json:"hidden"`
}
type DashboardInventory struct {
	Variants     int64 `db:"variants" json:"variants"`
	LowStock     int64 `db:"low_stock" json:"low_stock"`
	Unavailable  int64 `db:"unavailable" json:"unavailable"`
	Unreconciled int64 `db:"unreconciled" json:"unreconciled"`
	Active       int64 `db:"active" json:"active"`
}
type DashboardWorkload struct {
	Demo   bool   `db:"demo" json:"demo"`
	State  string `db:"state" json:"state"`
	Orders int64  `db:"orders" json:"orders"`
}

type DashboardTx interface {
	Membership(context.Context, int64) (*entities.BrandMembership, error)
	DashboardFinance(context.Context, DashboardRange) (*DashboardFinance, error)
	DashboardCatalog(context.Context) (*DashboardCatalog, error)
	DashboardInventory(context.Context) (*DashboardInventory, error)
	DashboardFulfillment(context.Context, DashboardRange) (*[]DashboardWorkload, error)
}

func (m *Management) Dashboard(ctx context.Context, actor, brand int64, period DashboardRange) (Dashboard, error) {
	view := Dashboard{From: period.From.Format("2006-01-02"), Until: period.Until.Format("2006-01-02")}
	if actor <= 0 || brand <= 0 {
		return view, ErrForbidden
	}
	store, ok := m.repo.(interface {
		WithinDashboard(context.Context, int64, func(DashboardTx) error) error
	})
	if !ok {
		return view, ErrForbidden
	}
	err := store.WithinDashboard(ctx, brand, func(repo DashboardTx) error {
		member, err := repo.Membership(ctx, actor)
		if err != nil {
			return err
		}
		if member == nil || member.Status() != entities.MembershipActive ||
			(member.Role() != entities.BrandOwner && member.Role() != entities.BrandEditor) {
			return ErrResourceHidden
		}
		permissions := BrandPermissions(member.Role(), member.Grants())
		if slices.Contains(permissions, financeRead) {
			view.Finance, err = repo.DashboardFinance(ctx, period)
			if err != nil {
				return err
			}
		}
		if slices.Contains(permissions, productsManage) {
			view.Catalog, err = repo.DashboardCatalog(ctx)
			if err != nil {
				return err
			}
		}
		if slices.Contains(permissions, inventoryRead) {
			view.Inventory, err = repo.DashboardInventory(ctx)
			if err != nil {
				return err
			}
		}
		if slices.Contains(permissions, ordersFulfill) {
			view.Fulfillment, err = repo.DashboardFulfillment(ctx, period)
		}
		return err
	})
	return view, err
}

type PromoStats struct {
	Confirmed int64  `json:"confirmed" db:"confirmed"`
	Buyers    int64  `json:"buyers" db:"buyers"`
	Discount  string `json:"discount_kopecks" db:"discount"`
	Held      int64  `json:"held" db:"held"`
	Remaining *int64 `json:"remaining" db:"remaining"`
}

func (m *Management) PromoStats(ctx context.Context, actor, brand, id int64, period DashboardRange) (result PromoStats, err error) {
	store, ok := m.repo.(interface {
		WithinDashboard(context.Context, int64, func(DashboardTx) error) error
	})
	if !ok {
		return result, ErrForbidden
	}
	err = store.WithinDashboard(ctx, brand, func(tx DashboardTx) error {
		member, e := tx.Membership(ctx, actor)
		if e != nil {
			return e
		}
		if member == nil || member.Status() != entities.MembershipActive || member.Role() != entities.BrandOwner {
			return ErrResourceHidden
		}
		perms := BrandPermissions(member.Role(), member.Grants())
		if !slices.Contains(perms, financeRead) || !slices.Contains(perms, promocodesStatsRead) {
			return ErrForbidden
		}
		reader, ok := tx.(interface {
			PromoStats(context.Context, int64, DashboardRange) (PromoStats, error)
		})
		if !ok {
			return ErrConflict
		}
		result, e = reader.PromoStats(ctx, id, period)
		return e
	})
	return
}
