package usecase

import (
	"context"
	"errors"

	"srez/internal/entities"
)

var ErrInventoryReviewChanged = errors.New("inventory reconciliation snapshot changed")
var ErrInventoryDrainRequired = errors.New("legacy inventory obligations must be resolved")

const maxInventoryInput = 1<<53 - 1

type InventoryReconciliation struct {
	LegacyAvailable int64  `db:"legacy_available" json:"legacy_available"`
	LegacyHeld      int64  `db:"legacy_held" json:"legacy_held"`
	LegacyCommitted int64  `db:"legacy_committed" json:"legacy_committed"`
	OpeningDelta    *int64 `db:"opening_delta" json:"opening_delta"`
	Staged          bool   `db:"staged" json:"staged"`
	Active          bool   `db:"active" json:"active"`
	Snapshot        string `db:"snapshot" json:"snapshot"`
	CanApprove      bool   `json:"can_approve"`
	CanAdjust       bool   `json:"can_adjust"`
}

type InventoryApproval struct {
	Command       entities.InventoryCommand
	Snapshot      string
	ConfirmHeld   bool
	ConfirmOrders bool
	ConfirmDelta  bool
}

type inventoryApprovalTx interface {
	InventoryActivationAllowed(context.Context) (bool, error)
	InventoryReconciliation(context.Context, int64) (InventoryReconciliation, error)
	ApproveInventory(context.Context, int64, InventoryApproval) (bool, error)
}

// EnableInventoryQA is called at dependency composition after verifying the
// loopback QA configuration. PostgreSQL separately checks the named QA role.
func (m *Management) EnableInventoryQA() { m.inventoryQA = true }

func (m *Management) InventoryQAEnabled() bool { return m.inventoryQA }

func (m *Management) InventoryReconciliation(ctx context.Context, actor, brandID, variantID int64) (view InventoryReconciliation, err error) {
	err = m.brand(ctx, actor, brandID, inventoryRead, func(tx ManagementTx, brand *entities.Brand) error {
		repository, ok := tx.(inventoryApprovalTx)
		if !ok {
			return ErrInventoryConflict
		}
		view, err = repository.InventoryReconciliation(ctx, variantID)
		if err != nil || !m.inventoryQA || brand.Status() == entities.BrandSuspended {
			return err
		}
		allowed, err := repository.InventoryActivationAllowed(ctx)
		if err != nil || !allowed {
			return err
		}
		member, err := tx.Membership(ctx, actor)
		if err != nil {
			return err
		}
		for _, permission := range BrandPermissions(member.Role(), member.Grants()) {
			switch permission {
			case inventoryReconcile:
				view.CanApprove = !view.Active && !view.Staged && view.LegacyHeld == 0 && view.LegacyCommitted == 0
			case inventoryManage:
				view.CanAdjust = view.Active
			}
		}
		return nil
	})
	return
}

func (m *Management) ApproveInventory(ctx context.Context, actor int64, approval InventoryApproval) (applied bool, err error) {
	cmd := approval.Command
	if !m.inventoryQA {
		return false, ErrForbidden
	}
	if cmd.Action != entities.InventoryInitialize || (cmd.Reason != "physical_count" && cmd.Reason != "opening_adjustment") ||
		cmd.Quantity > maxInventoryInput || len(approval.Snapshot) != 64 || !approval.ConfirmHeld || !approval.ConfirmOrders || !approval.ConfirmDelta {
		return false, entities.ErrInvalidValue
	}
	if err = cmd.Validate(); err != nil {
		return false, err
	}
	err = m.inventoryQAMutation(ctx, actor, cmd.BrandID, inventoryReconcile, func(tx ManagementTx, repo inventoryApprovalTx) error {
		applied, err = repo.ApproveInventory(ctx, actor, approval)
		return err
	})
	return applied && err == nil, err
}

func (m *Management) AdjustInventory(ctx context.Context, actor int64, cmd entities.InventoryCommand) (applied bool, err error) {
	if !m.inventoryQA {
		return false, ErrForbidden
	}
	if !((cmd.Action == entities.InventoryCorrect && (cmd.Reason == "physical_count" || cmd.Reason == "stock_damage")) ||
		(cmd.Action == entities.InventoryReplenish && cmd.Reason == "supplier_receipt")) ||
		cmd.Quantity > maxInventoryInput || cmd.ExpectedVersion > maxInventoryInput {
		return false, entities.ErrInvalidValue
	}
	if err = cmd.Validate(); err != nil {
		return false, err
	}
	err = m.inventoryQAMutation(ctx, actor, cmd.BrandID, inventoryManage, func(tx ManagementTx, _ inventoryApprovalTx) error {
		core, ok := tx.(inventoryCoreTx)
		if !ok {
			return ErrInventoryConflict
		}
		applied, err = core.ApplyInventoryCommand(ctx, actor, cmd, true)
		return err
	})
	return applied && err == nil, err
}

func (m *Management) inventoryQAMutation(ctx context.Context, actor, brandID int64, permission BrandPermission, fn func(ManagementTx, inventoryApprovalTx) error) error {
	return m.brand(ctx, actor, brandID, permission, func(tx ManagementTx, brand *entities.Brand) error {
		repo, ok := tx.(inventoryApprovalTx)
		if !ok || brand.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		allowed, err := repo.InventoryActivationAllowed(ctx)
		if err != nil {
			return err
		}
		if !allowed {
			return ErrForbidden
		}
		return fn(tx, repo)
	})
}
