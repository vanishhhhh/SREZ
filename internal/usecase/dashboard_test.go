package usecase

import (
	"testing"
	"time"
)

func TestDashboardRange(t *testing.T) {
	now := time.Date(2026, 12, 8, 1, 0, 0, 0, time.FixedZone("MSK", 3*3600))
	r, err := ParseDashboardRange("", "", now)
	if err != nil || r.Until.Format(time.DateOnly) != "2026-12-08" || r.Until.Sub(r.From) != 30*24*time.Hour {
		t.Fatal(r, err)
	}
	for _, values := range [][2]string{{"2026-01-01", ""}, {"2026-02-31", "2026-03-03"}, {"2026-01-01", "2026-01-01"}, {"2026-01-01", "2026-04-02"}} {
		if _, err := ParseDashboardRange(values[0], values[1], now); err == nil {
			t.Fatal("invalid range accepted", values)
		}
	}
	if _, err := ParseDashboardRange("2026-01-01", "2026-04-01", now); err != nil {
		t.Fatal(err)
	}
}
