package usecase

import (
	"context"
	"errors"
	"srez/internal/entities"
	"testing"
	"time"
)

type permissionTx struct {
	ManagementTx
	member *entities.BrandMembership
}

func (t permissionTx) Membership(context.Context, int64) (*entities.BrandMembership, error) {
	return t.member, nil
}
func TestBrandRolePolicy(t *testing.T) {
	now := time.Now().UTC()
	owner, e := entities.NewOwnerMembership(1, 1, now)
	if e != nil {
		t.Fatal(e)
	}
	invited, e := entities.NewEditorInvitation(2, 1, 1, now)
	if e != nil {
		t.Fatal(e)
	}
	active := *invited
	if e = active.Accept(now); e != nil {
		t.Fatal(e)
	}
	revoked := active
	if e = revoked.Revoke(now); e != nil {
		t.Fatal(e)
	}
	declined := *invited
	if e = declined.Decline(now); e != nil {
		t.Fatal(e)
	}
	for _, tt := range []struct {
		name       string
		member     *entities.BrandMembership
		permission BrandPermission
		want       error
	}{{"owner", owner, brandEdit, nil}, {"editor", &active, "", nil}, {"editor settings", &active, brandEdit, ErrForbidden}, {"guest", nil, "", ErrResourceHidden}, {"invited", invited, "", ErrResourceHidden}, {"revoked", &revoked, "", ErrResourceHidden}, {"declined", &declined, "", ErrResourceHidden}} {
		t.Run(tt.name, func(t *testing.T) {
			e := authorize(context.Background(), permissionTx{member: tt.member}, 1, tt.permission)
			if !errors.Is(e, tt.want) {
				t.Fatal(e)
			}
		})
	}
}
