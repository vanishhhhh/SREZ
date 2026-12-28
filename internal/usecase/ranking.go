package usecase

import (
	"errors"
	"math"
)

// RankingConfig is server-owned. Only the V1 formula is supported.
type RankingConfig struct {
	Version                                     int
	Quality, Freshness, Discovery, Availability float64
	FreshDays, BrandDays, Diversity             float64
	BlockSize, MinAvailable                     int
	PhotoCap, WordCap                           int
}

func EditorialRanking() RankingConfig {
	return RankingConfig{Version: 1, Quality: .40, Freshness: .30, Discovery: .15, Availability: .15,
		FreshDays: 60, BrandDays: 60, Diversity: .11, PhotoCap: 4, WordCap: 12, BlockSize: 12, MinAvailable: 9}
}

func (c RankingConfig) Validate() error {
	invalid := errors.New("invalid catalog ranking configuration")
	if c.BlockSize < 1 || c.BlockSize > 100 || c.MinAvailable < 0 || c.MinAvailable > c.BlockSize {
		return invalid
	}
	if c.Version != 1 || c.PhotoCap < 2 || c.PhotoCap > 10 || c.WordCap < 1 || c.WordCap > 50 {
		return invalid
	}
	for _, v := range []float64{c.Quality, c.Freshness, c.Discovery, c.Availability, c.Diversity} {
		if !(v >= 0 && v <= 1) {
			return invalid
		}
	}
	for _, v := range []float64{c.FreshDays, c.BrandDays} {
		if !(v >= 1 && v <= 3650) {
			return invalid
		}
	}
	if math.Abs(c.Quality+c.Freshness+c.Discovery+c.Availability-1) > 1e-9 {
		return invalid
	}
	return nil
}
