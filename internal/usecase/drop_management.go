package usecase

import (
	"context"
	"strings"
	"unicode/utf8"

	"srez/internal/entities"
)

type DropSelection struct {
	Search        string
	Limit, Offset int
	EligibleOnly  bool
}
type DropCandidate struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Status   string `json:"status"`
	Selected bool   `json:"selected"`
	Eligible bool   `json:"eligible"`
	Reason   string `json:"unavailable_reason,omitempty"`
}
type DropOptions struct {
	Items []DropCandidate `json:"items"`
	More  bool            `json:"has_more"`
}
type DropMember struct {
	ID     int64                  `json:"id"`
	Name   string                 `json:"name"`
	Status entities.ProductStatus `json:"status"`
	Ready  bool                   `json:"publication_ready"`
}
type DropDetail struct {
	entities.Drop
	Active   bool         `json:"brand_active"`
	Ready    bool         `json:"publication_ready"`
	Products []DropMember `json:"products"`
}

func (s *Drops) Options(ctx context.Context, user, brand, id int64, q DropSelection) (DropOptions, error) {
	var out DropOptions
	if q.Limit < 1 || q.Limit > 50 || q.Offset < 0 || q.Offset > 100000 || utf8.RuneCountInString(q.Search) > 100 || strings.ContainsRune(q.Search, 0) || !utf8.ValidString(q.Search) {
		return out, entities.ErrInvalidValue
	}
	err := s.management.brand(ctx, user, brand, productsManage, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		if id != 0 {
			if _, e := tx.LoadDrop(ctx, id); e != nil {
				return e
			}
		}
		rows, e := tx.DropCandidates(ctx, id, q)
		if e != nil {
			return e
		}
		out.More = len(rows) > q.Limit
		out.Items = rows[:min(len(rows), q.Limit)]
		return nil
	})
	return out, err
}

func (s *Drops) Detail(ctx context.Context, user, brand, id int64) (DropDetail, error) {
	var out DropDetail
	err := s.management.brand(ctx, user, brand, productsManage, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		d, e := tx.LoadDrop(ctx, id)
		if e != nil {
			return e
		}
		out = DropDetail{Drop: d, Active: b.Status() == entities.BrandActive, Ready: len(d.ProductIDs) > 0, Products: []DropMember{}}
		for _, pid := range d.ProductIDs {
			p, e := tx.Product(ctx, pid)
			if e != nil {
				return e
			}
			if p == nil || p.BrandID() != brand {
				return ErrResourceHidden
			}
			ready := false
			if p.Status() == entities.ProductDraft {
				data, e := tx.Publication(ctx, pid)
				if e != nil {
					return e
				}
				ready = p.ValidatePublication(data) == nil
			}
			out.Ready = out.Ready && ready
			out.Products = append(out.Products, DropMember{p.ID(), p.Name(), p.Status(), ready})
		}
		return nil
	})
	return out, err
}
