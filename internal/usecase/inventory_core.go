package usecase

import (
	"context"

	"srez/internal/entities"
)

type inventoryCoreTx interface {
	ApplyStagedInventory(context.Context, int64, entities.InventoryCommand) (bool, error)
}

// StageInventory is an internal command entry point for operator decisions.
// The brand transaction holds current membership through replay and mutation.
func (m *Management) StageInventory(ctx context.Context, actor int64, cmd entities.InventoryCommand) (applied bool, err error) {
	if actor <= 0 {
		return false, ErrForbidden
	}
	var permission BrandPermission
	switch cmd.Action {
	case entities.InventoryInitialize:
		permission = inventoryReconcile
	case entities.InventoryReleaseAllocated, entities.InventoryConsume:
		permission = ordersFulfill
	case entities.InventoryReplenish, entities.InventoryCorrect, entities.InventoryRestock:
		permission = inventoryManage
	default:
		return false, ErrForbidden
	}
	if err = cmd.Validate(); err != nil {
		return false, err
	}
	err = m.brand(ctx, actor, cmd.BrandID, permission, func(tx ManagementTx, brand *entities.Brand) error {
		applied, err = stageInventory(ctx, tx, brand, actor, cmd)
		return err
	})
	return applied && err == nil, err
}

// StageOrderInventory is for trusted internal reservation and payment
// decisions. No transport exposes these staged commands.
func (m *Management) StageOrderInventory(ctx context.Context, cmd entities.InventoryCommand) (applied bool, err error) {
	switch cmd.Action {
	case entities.InventoryReserve, entities.InventoryRelease, entities.InventoryAllocate:
	default:
		return false, ErrForbidden
	}
	if err = cmd.Validate(); err != nil {
		return false, err
	}
	err = m.repo.WithinBrand(ctx, cmd.BrandID, func(tx ManagementTx, brand *entities.Brand) error {
		applied, err = stageInventory(ctx, tx, brand, 0, cmd)
		return err
	})
	return applied && err == nil, err
}

func stageInventory(ctx context.Context, tx ManagementTx, brand *entities.Brand, actor int64, cmd entities.InventoryCommand) (bool, error) {
	if brand.Status() == entities.BrandSuspended {
		return false, ErrForbidden
	}
	core, ok := tx.(inventoryCoreTx)
	if !ok {
		return false, ErrInventoryConflict
	}
	return core.ApplyStagedInventory(ctx, actor, cmd)
}
