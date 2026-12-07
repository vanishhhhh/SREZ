package usecase

import (
	"context"
	"errors"
	"strings"
	"testing"
)

type reviewProbe struct {
	writes int
	text   string
}

func (*reviewProbe) ListReviews(context.Context, int64, string, int, int) (*ReviewPage, error) {
	return &ReviewPage{}, nil
}
func (*reviewProbe) MyReview(context.Context, int64, int64) (*Review, bool, error) {
	return nil, false, nil
}
func (p *reviewProbe) WriteReview(_ context.Context, _, _ int64, _ string, _ int, s string) (*Review, error) {
	p.writes++
	p.text = s
	return &Review{}, nil
}
func TestReviewValidation(t *testing.T) {
	p := &reviewProbe{}
	r := NewReviews(p)
	ctx := context.Background()
	for _, tc := range []struct {
		rating int
		text   string
	}{{0, "ok"}, {6, "ok"}, {1, "  "}, {5, strings.Repeat("я", 2001)}, {3, "\x00"}, {3, string([]byte{0xff})}} {
		if _, e := r.Write(ctx, 1, 1, "create", tc.rating, tc.text); !errors.Is(e, ErrReviewInvalid) {
			t.Fatalf("accepted invalid data: %#v %v", tc, e)
		}
	}
	if p.writes != 0 {
		t.Fatal("invalid data reached repository")
	}
	if _, e := r.Write(ctx, 1, 1, "create", 5, "  отлично  "); e != nil || p.text != "отлично" {
		t.Fatalf("valid review: %q %v", p.text, e)
	}
	for _, tc := range []struct {
		s    string
		p, l int
	}{{"other", 1, 20}, {"newest", 0, 20}, {"newest", 1, 101}, {"newest", 100001, 20}} {
		if _, e := r.List(ctx, 1, tc.s, tc.p, tc.l); !errors.Is(e, ErrReviewInvalid) {
			t.Fatalf("accepted invalid query: %#v", tc)
		}
	}
}
