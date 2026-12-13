package usecase

import (
	"context"
	"slices"

	"srez/internal/entities"
)

type BrandPermission string

const (
	brandEdit          BrandPermission = "brand.edit"
	studioEdit         BrandPermission = "studio.edit"
	studioPublish      BrandPermission = "studio.publish"
	productsManage     BrandPermission = "products.manage"
	ordersRead         BrandPermission = "orders.read"
	ordersFulfill      BrandPermission = "orders.fulfill"
	inventoryRead      BrandPermission = "inventory.read"
	inventoryManage    BrandPermission = "inventory.manage"
	inventoryReconcile BrandPermission = "inventory.reconcile"
	deliveryManage     BrandPermission = "delivery.manage"
	teamManage         BrandPermission = "team.manage"
	financeRead        BrandPermission = "finance.read"
)

const (
	promocodesManage    BrandPermission = "promocodes.manage"
	promocodesStatsRead BrandPermission = "promocodes.stats.read"
)

func BrandPermissions(role entities.BrandRole, grants []string) []BrandPermission {
	if role == entities.BrandOwner {
		return []BrandPermission{brandEdit, studioEdit, studioPublish, productsManage, ordersRead, ordersFulfill, inventoryRead, inventoryManage, inventoryReconcile, deliveryManage, teamManage, financeRead, promocodesManage, promocodesStatsRead}
	}
	permissions := make([]BrandPermission, 0)
	editor, support := slices.Contains(grants, "editor"), slices.Contains(grants, "support")
	if editor {
		permissions = append(permissions, studioEdit, productsManage, inventoryManage)
	}
	if support {
		permissions = append(permissions, ordersRead, ordersFulfill, deliveryManage)
	}
	if editor || support {
		permissions = append(permissions, inventoryRead)
	}
	return permissions
}

func validateStaffGrants(grants []string) ([]string, error) {
	if len(grants) == 0 || len(grants) > 2 {
		return nil, entities.ErrInvalidValue
	}
	for _, grant := range grants {
		if grant != "editor" && grant != "support" {
			return nil, entities.ErrInvalidValue
		}
	}
	ordered := slices.Clone(grants)
	slices.Sort(ordered)
	if len(ordered) == 2 && ordered[0] == ordered[1] {
		return nil, entities.ErrInvalidValue
	}
	return ordered, nil
}

func (m *Management) ChangeStaffGrants(ctx context.Context, actor, brand, target int64, grants []string) error {
	ordered, err := validateStaffGrants(grants)
	if err != nil {
		return err
	}
	return m.brand(ctx, actor, brand, teamManage, func(tx ManagementTx, _ *entities.Brand) error {
		member, err := tx.Membership(ctx, target)
		if err != nil {
			return err
		}
		if member == nil {
			return ErrResourceHidden
		}
		if actor == target || member.Role() == entities.BrandOwner {
			return ErrForbidden
		}
		if member.Status() != entities.MembershipActive && member.Status() != entities.MembershipInvited {
			return ErrConflict
		}
		return tx.ReplaceGrants(ctx, actor, *member, ordered)
	})
}
