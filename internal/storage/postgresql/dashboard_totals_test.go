package postgresql

import (
	"srez/internal/usecase"
	"testing"
)

func TestDashboardTotals(t *testing.T) {
	v, err := dashboardTotals([]usecase.DashboardDay{
		{GrossKopecks: "9223372036854775807", DiscountKopecks: "7"},
		{GrossKopecks: "200", DiscountKopecks: "100", UnallocatedRefundOrders: 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	s := v.Demo
	if s.GrossKopecks != "9223372036854776007" || s.NetKopecks != "9223372036854775900" || s.DiscountKopecks != "107" || s.Trend[1].NetKopecks != "100" || s.UnallocatedRefundOrders != 1 || v.Commercial != nil {
		t.Fatal(s)
	}
	for _, bad := range []string{"-1", "101", "1.2"} {
		if _, err := dashboardTotals([]usecase.DashboardDay{{GrossKopecks: "100", DiscountKopecks: bad}}); err == nil {
			t.Fatal(bad)
		}
	}
}
