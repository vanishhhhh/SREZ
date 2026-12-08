package usecase

import (
	"context"
	"errors"

	"srez/internal/entities"
)

var ErrFulfillmentIneligible = errors.New("order is not eligible for fulfillment")

type fulfillmentTx interface {
	BrandFulfillment(context.Context, int64) (entities.FulfillmentStatus, error)
	ApplyFulfillment(context.Context, int64, entities.FulfillmentCommand) (bool, error)
	ResolveLegacyFulfillment(context.Context, int64, entities.LegacyFulfillmentResolution) (bool, error)
}

func (m *Management) FulfillBrandOrder(ctx context.Context, actor int64, cmd entities.FulfillmentCommand) (applied bool, err error) {
	if err := cmd.Validate(); err != nil {
		return false, err
	}
	err = m.brand(ctx, actor, cmd.BrandID, ordersFulfill, func(tx ManagementTx, brand *entities.Brand) error {
		if brand.Status() == entities.BrandSuspended && !allowedWhileSuspended(cmd.Action) {
			return ErrForbidden
		}
		repo, ok := tx.(fulfillmentTx)
		if !ok {
			return ErrFulfillmentIneligible
		}
		applied, err = repo.ApplyFulfillment(ctx, actor, cmd)
		return err
	})
	return applied && err == nil, err
}

func (m *Management) ResolveLegacyFulfillment(ctx context.Context, actor int64, resolution entities.LegacyFulfillmentResolution) (applied bool, err error) {
	if err := resolution.Validate(); err != nil {
		return false, err
	}
	err = m.brand(ctx, actor, resolution.BrandID, inventoryReconcile, func(tx ManagementTx, _ *entities.Brand) error {
		repo, ok := tx.(fulfillmentTx)
		if !ok {
			return ErrFulfillmentIneligible
		}
		applied, err = repo.ResolveLegacyFulfillment(ctx, actor, resolution)
		return err
	})
	return applied && err == nil, err
}

func (m *Management) BrandFulfillment(ctx context.Context, actor, brandID, brandOrderID int64) (view entities.FulfillmentStatus, err error) {
	if brandID <= 0 || brandOrderID <= 0 {
		return view, entities.ErrInvalidValue
	}
	err = m.brand(ctx, actor, brandID, ordersRead, func(tx ManagementTx, _ *entities.Brand) error {
		repo, ok := tx.(fulfillmentTx)
		if !ok {
			return ErrFulfillmentIneligible
		}
		view, err = repo.BrandFulfillment(ctx, brandOrderID)
		return err
	})
	return
}
