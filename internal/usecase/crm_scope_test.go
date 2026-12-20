package usecase

import (
	"context"
	"errors"
	"testing"

	"srez/internal/integration"
)

type deniedCRMOwner struct{ called bool }

func (r *deniedCRMOwner) WithinCRMBrand(_ context.Context, brand, actor int64, _ func(CRMTx) error) error {
	r.called = brand == 29 && actor == 42
	return ErrForbidden
}

func TestAllBrandsKeepsOwnerChecksAndRefreshesWorkerScope(t *testing.T) {
	ctx := context.Background()
	repo := &deniedCRMOwner{}
	var linked []int64
	svc := NewCRMForAllBrands(repo, integration.Registry{}, &integration.CredentialKeys{}, func(context.Context) ([]int64, error) { return linked, nil })
	if svc.allowsBrand(0) || !svc.allowsBrand(999) {
		t.Fatal("wrong brand scope")
	}
	if _, err := svc.List(ctx, 42, 29, 0); !errors.Is(err, ErrForbidden) || !repo.called {
		t.Fatal("owner check bypassed")
	}
	if ids, err := svc.workerBrands(ctx); err != nil || ids == nil || len(ids) != 0 {
		t.Fatal("empty worker scope must not be unrestricted")
	}
	linked = []int64{999}
	if ids, err := svc.workerBrands(ctx); err != nil || len(ids) != 1 || ids[0] != 999 {
		t.Fatal("new connection was missed")
	}
	if svc.bitrixBrands[999] {
		t.Fatal("unexpected Bitrix access")
	}
	limited := NewCRM(repo, integration.Registry{}, &integration.CredentialKeys{}, []int64{14})
	if limited.allowsBrand(29) || !limited.allowsBrand(14) {
		t.Fatal("explicit allowlist ignored")
	}
}
