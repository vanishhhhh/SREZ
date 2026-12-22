package usecase

import (
	"context"
	"slices"
	"time"

	"srez/internal/entities"
)

type PlatformAction string

const (
	PlatformMe           PlatformAction = "me"
	PlatformDashboard    PlatformAction = "dashboard"
	PlatformOrders       PlatformAction = "orders"
	PlatformOrder        PlatformAction = "order"
	PlatformBrandOptions PlatformAction = "brand-options"
	PlatformBrands       PlatformAction = "brands"
	PlatformBrand        PlatformAction = "brand"
)

// Only capabilities implemented by this read API can be returned to the client.
const (
	platformAnalytics = "platform.analytics.read"
	platformOrders    = "platform.orders.read"
	platformBrands    = "platform.brands.read"
)

func platformPermissions(role string) []string {
	switch role {
	case "platform_admin":
		return []string{platformAnalytics, platformOrders, platformBrands}
	case "platform_viewer":
		return []string{platformOrders, platformBrands}
	case "finance_operator", "finance_approver":
		return []string{platformOrders}
	default:
		return nil
	}
}

func platformAllowed(action PlatformAction, perms []string) bool {
	if len(perms) == 0 {
		return false
	}
	switch action {
	case PlatformMe:
		return true
	case PlatformDashboard:
		return slices.Contains(perms, platformAnalytics)
	case PlatformOrder, PlatformOrders:
		return slices.Contains(perms, platformOrders)
	case PlatformBrand, PlatformBrands, PlatformBrandOptions:
		return slices.Contains(perms, platformBrands)
	default:
		return false
	}
}

type PlatformIdentity struct {
	UserID      int64    `json:"user_id"`
	Role        string   `json:"role"`
	Permissions []string `json:"permissions"`
}
type PlatformFilter struct {
	Ascending, Activity                        bool
	Search, Capture                            string
	Invalid                                    bool
	ID, OrderID, BrandOrderID, BrandID, Before int64
	Limit                                      int
	From, Until, Status, PaymentState          string
}
type PlatformPage[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"next_cursor,omitempty"`
}
type PlatformDay struct {
	PlatformTurnover
	Confirmed int64  `json:"confirmed_test_payments"`
	Simulated int64  `json:"simulated_payments"`
	Date      string `json:"date"`
	Orders    int64  `json:"orders"`
}
type PlatformTurnover struct {
	Confirmed string `db:"turnover" json:"test_turnover_kopecks"`
	Simulated string `db:"sim_turnover" json:"simulated_turnover_kopecks"`
}
type PlatformSummary struct {
	PlatformTurnover
	Brands    int64         `json:"brands"`
	Orders    int64         `json:"orders"`
	Confirmed int64         `json:"confirmed_test_payments"`
	Simulated int64         `json:"simulated_payments"`
	Cancelled int64         `json:"cancelled_orders"`
	Refunded  int64         `json:"orders_with_refunds"`
	Review    int64         `json:"manual_review_orders"`
	Trend     []PlatformDay `json:"trend"`
}
type PlatformBrandOption struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}
type PlatformBrandRow struct {
	Slug      string `json:"slug"`
	Confirmed int64  `json:"confirmed_test_payments"`
	Simulated int64  `json:"simulated_payments"`
	PlatformTurnover
	ID       int64     `json:"id"`
	Name     string    `json:"name"`
	Status   string    `json:"status"`
	Created  time.Time `json:"created_at"`
	Products int64     `json:"products"`
	Orders   int64     `json:"orders"`
}
type PlatformOrderRow struct {
	Quantity   int64      `json:"quantity"`
	BrandName  string     `db:"brand_name" json:"brand_name,omitempty"`
	ID         int64      `json:"id"`
	Created    time.Time  `json:"created_at"`
	Total      string     `json:"total_kopecks"`
	Status     string     `json:"status"`
	Payment    string     `json:"payment_state"`
	Basis      string     `json:"payment_basis"`
	Verified   bool       `json:"capture_verified"`
	PaidAt     *time.Time `db:"paid_at" json:"verified_at,omitempty"`
	BrandCount int64      `db:"brand_count" json:"brand_count"`
	Refunded   string     `json:"refunded_kopecks"`
}
type PlatformOrderDetail struct {
	PlatformOrderRow
	Brands  []PlatformSuborder `json:"brand_orders"`
	Refunds []PlatformRefund   `json:"refunds"`
	Events  []PlatformEvent    `json:"events"`
}
type PlatformSuborder struct {
	ID       int64          `json:"id"`
	BrandID  int64          `db:"brand_id" json:"brand_id"`
	Name     string         `json:"brand_name"`
	Gross    string         `json:"subtotal_kopecks"`
	Discount string         `json:"discount_kopecks"`
	Total    string         `json:"total_kopecks"`
	Items    []PlatformItem `json:"items"`
}
type PlatformItem struct {
	Image     string `json:"image_url,omitempty"`
	ID        int64  `json:"id"`
	BrandID   int64  `db:"brand_id" json:"-"`
	ProductID int64  `db:"product_id" json:"product_id"`
	Name      string `json:"product_name"`
	Size      string `json:"size"`
	Color     string `json:"color"`
	Quantity  int64  `json:"quantity"`
	Unit      string `json:"unit_price_kopecks"`
	Gross     string `json:"subtotal_kopecks"`
	Discount  string `json:"discount_kopecks"`
	Total     string `json:"total_kopecks"`
}
type PlatformRefund struct {
	Created   time.Time `json:"created_at"`
	Status    string    `json:"status"`
	Amount    string    `json:"amount_kopecks"`
	Confirmed bool      `json:"confirmed"`
}
type PlatformEvent struct {
	At       time.Time `json:"at"`
	Kind     string    `json:"kind"`
	Suborder *int64    `json:"brand_order_id,omitempty"`
}

type PlatformReader interface {
	Summary(context.Context, PlatformFilter) (PlatformSummary, error)
	Orders(context.Context, PlatformFilter) (PlatformPage[PlatformOrderRow], error)
	Order(context.Context, int64) (PlatformOrderDetail, error)
	BrandOptions(context.Context, PlatformFilter) (PlatformPage[PlatformBrandOption], error)
	Brands(context.Context, PlatformFilter) (PlatformPage[PlatformBrandRow], error)
	Brand(context.Context, PlatformFilter) (PlatformBrandRow, error)
}
type PlatformRepository interface {
	WithinPlatform(context.Context, int64, func(string, PlatformReader) error) error
}
type PlatformAdmin struct{ repo PlatformRepository }

func NewPlatformAdmin(repo PlatformRepository) *PlatformAdmin { return &PlatformAdmin{repo: repo} }

// The permission check and the complete read use one database snapshot.
// Never return partial data after a failed query or commit.
func (a *PlatformAdmin) Read(ctx context.Context, uid int64, action PlatformAction, f PlatformFilter) (any, error) {
	if uid <= 0 {
		return nil, ErrForbidden
	}
	var data any
	err := a.repo.WithinPlatform(ctx, uid, func(role string, r PlatformReader) error {
		perms := platformPermissions(role)
		if !platformAllowed(action, perms) {
			return ErrForbidden
		}
		if f.Invalid {
			return entities.ErrInvalidValue
		}
		if (action == PlatformOrders || action == PlatformBrands || action == PlatformBrandOptions) && (f.Limit < 1 || f.Limit > 50) {
			return entities.ErrInvalidValue
		}
		if (action == PlatformOrder || action == PlatformBrand) && f.ID < 1 {
			return entities.ErrInvalidValue
		}
		var err error
		switch action {
		case PlatformMe:
			data = PlatformIdentity{UserID: uid, Role: role, Permissions: perms}
		case PlatformDashboard:
			data, err = r.Summary(ctx, f)
		case PlatformOrders:
			data, err = r.Orders(ctx, f)
		case PlatformOrder:
			data, err = r.Order(ctx, f.ID)
		case PlatformBrandOptions:
			data, err = r.BrandOptions(ctx, f)
		case PlatformBrands:
			data, err = r.Brands(ctx, f)
		case PlatformBrand:
			data, err = r.Brand(ctx, f)
		default:
			return ErrForbidden
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return data, nil
}
