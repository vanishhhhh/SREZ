package usecase

import (
	"context"
	"errors"
	"slices"
	"testing"
)

func TestPlatformPermissionMatrix(t *testing.T) {
	orders := []PlatformAction{PlatformMe, PlatformOrders, PlatformOrder}
	viewer := append(slices.Clone(orders), PlatformBrands, PlatformBrand, PlatformBrandOptions)
	all := append(slices.Clone(viewer), PlatformDashboard)
	for role, allowed := range map[string][]PlatformAction{
		"platform_admin": all, "platform_viewer": viewer,
		"finance_operator": orders, "finance_approver": orders,
		"owner": nil, "editor": nil, "payment_refund_operators": nil, "": nil, "admin": nil,
	} {
		for _, action := range append(slices.Clone(all), "finance.read", "payout.approve", "") {
			if platformAllowed(action, platformPermissions(role)) != slices.Contains(allowed, action) {
				t.Errorf("role=%q action=%q", role, action)
			}
		}
	}
}

type platformFailedCommit struct{ err error }

func (f platformFailedCommit) WithinPlatform(_ context.Context, _ int64, fn func(string, PlatformReader) error) error {
	if err := fn("platform_admin", nil); err != nil {
		return err
	}
	return f.err
}

func TestPlatformReadFailsClosed(t *testing.T) {
	failed := errors.New("commit failed")
	app := NewPlatformAdmin(platformFailedCommit{failed})
	for _, tc := range []struct {
		id     int64
		action PlatformAction
		want   error
	}{
		{0, PlatformMe, ErrForbidden},
		{1, "unknown", ErrForbidden},
		{1, PlatformMe, failed},
	} {
		got, err := app.Read(t.Context(), tc.id, tc.action, PlatformFilter{})
		if got != nil || !errors.Is(err, tc.want) {
			t.Fatalf("returned %v, %v", got, err)
		}
	}
}
