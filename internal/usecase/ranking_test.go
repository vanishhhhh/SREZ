package usecase

import (
	"math"
	"testing"
)

func TestRankingConfiguration(t *testing.T) {
	c := EditorialRanking()
	if c.Validate() != nil || c.Quality != .40 || c.Freshness != .30 || c.Discovery != .15 || c.Availability != .15 ||
		c.FreshDays != 60 || c.BrandDays != 60 || c.Diversity != .11 || c.BlockSize != 12 || c.MinAvailable != 9 || c.PhotoCap != 4 || c.WordCap != 12 {
		t.Fatal(c)
	}
	for _, change := range []func(*RankingConfig){
		func(c *RankingConfig) { c.Quality = math.NaN() },
		func(c *RankingConfig) { c.Diversity = math.Inf(1) },
		func(c *RankingConfig) { c.Availability = -.1; c.Quality += .25 },
		func(c *RankingConfig) { c.Freshness += .01 },
		func(c *RankingConfig) { c.FreshDays = 0 },
		func(c *RankingConfig) { c.BrandDays = math.NaN() },
		func(c *RankingConfig) { c.WordCap = 0 },
		func(c *RankingConfig) { c.PhotoCap = 1 },
		func(c *RankingConfig) { c.MinAvailable = -1 },
		func(c *RankingConfig) { c.MinAvailable = 13 },
		func(c *RankingConfig) { c.BlockSize = 0 },
		func(c *RankingConfig) { c.Version = 2 },
	} {
		bad := c
		change(&bad)
		if bad.Validate() == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}
