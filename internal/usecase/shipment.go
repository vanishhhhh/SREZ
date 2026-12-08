package usecase

import (
	"context"
	"regexp"
	"time"

	"srez/internal/entities"
)

type Shipment struct {
	Carrier  string `db:"carrier" json:"carrier"`
	Tracking string `db:"tracking" json:"tracking"`
	Version  int64  `db:"version" json:"version"`
}

type FulfillmentEvent struct {
	Action     string    `db:"action" json:"action"`
	State      string    `db:"state" json:"state"`
	Provenance string    `db:"provenance" json:"provenance"`
	CreatedAt  time.Time `db:"created_at" json:"created_at"`
}

type ShipmentView struct {
	CanSetShipment     bool                         `json:"can_set_shipment"`
	CanAccessRecipient bool                         `json:"can_access_recipient"`
	CanResolveLegacy   bool                         `json:"can_resolve_legacy"`
	State              entities.FulfillmentState    `json:"state"`
	Version            int64                        `json:"version"`
	Returned           bool                         `json:"returned"`
	Shipment           *Shipment                    `json:"shipment"`
	Actions            []entities.FulfillmentAction `json:"actions"`
	Events             []FulfillmentEvent           `json:"events"`
}

type Recipient struct {
	Name       string `db:"recipient_name" json:"name"`
	Phone      string `db:"phone" json:"phone"`
	Region     string `db:"region" json:"region"`
	City       string `db:"city" json:"city"`
	Street     string `db:"street" json:"street"`
	House      string `db:"house" json:"house"`
	Building   string `db:"building" json:"building"`
	Structure  string `db:"structure" json:"structure"`
	Apartment  string `db:"apartment" json:"apartment"`
	PostalCode string `db:"postal_code" json:"postal_code"`
}

type shipmentTx interface {
	ShipmentView(context.Context, int64, bool, bool) (ShipmentView, error)
	SaveShipment(context.Context, int64, int64, Shipment, string) (bool, error)
	AttestTransition(context.Context, int64, entities.FulfillmentCommand) (bool, error)
	ResolveVerifiedLegacy(context.Context, int64, entities.LegacyFulfillmentResolution) (bool, error)
	RecipientAccess(context.Context, int64, int64, int64, string) (Recipient, error)
}

var trackingPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,63}$`)
var shipmentKey = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func (m *Management) shipment(ctx context.Context, actor, brand, order int64, permission BrandPermission, fn func(shipmentTx, ManagementTx, bool) error) error {
	if brand <= 0 || order <= 0 {
		return entities.ErrInvalidValue
	}
	return m.brand(ctx, actor, brand, permission, func(tx ManagementTx, b *entities.Brand) error {
		repo, ok := tx.(shipmentTx)
		if !ok {
			return ErrFulfillmentIneligible
		}
		return fn(repo, tx, b.Status() == entities.BrandSuspended)
	})
}
func (m *Management) ShipmentView(ctx context.Context, actor, brand, order int64) (view ShipmentView, err error) {
	err = m.shipment(ctx, actor, brand, order, ordersRead, func(repo shipmentTx, tx ManagementTx, suspended bool) error {
		can := authorize(ctx, tx, actor, ordersFulfill)
		if can != nil && can != ErrForbidden {
			return can
		}
		view, err = repo.ShipmentView(ctx, order, can == nil, suspended)
		if err != nil {
			return err
		}
		legacy := authorize(ctx, tx, actor, inventoryReconcile)
		view.CanResolveLegacy = legacy == nil
		if legacy != nil && legacy != ErrForbidden {
			return legacy
		}
		return nil
	})
	return
}
func (m *Management) SaveShipment(ctx context.Context, actor, brand, order int64, s Shipment, key string) (applied bool, err error) {
	switch s.Carrier {
	case "postal", "courier", "pickup", "other":
	default:
		return false, entities.ErrInvalidValue
	}
	if s.Version < 0 || !trackingPattern.MatchString(s.Tracking) || !shipmentKey.MatchString(key) {
		return false, entities.ErrInvalidValue
	}
	err = m.shipment(ctx, actor, brand, order, ordersFulfill, func(repo shipmentTx, _ ManagementTx, suspended bool) error {
		if suspended {
			return ErrForbidden
		}
		applied, err = repo.SaveShipment(ctx, actor, order, s, key)
		return err
	})
	return applied && err == nil, err
}

func allowedWhileSuspended(action entities.FulfillmentAction) bool {
	switch action {
	case entities.FulfillmentDeliver, entities.FulfillmentReportException, entities.FulfillmentReceiveReturn, entities.FulfillmentCancel:
		return true
	}
	return false
}

func (m *Management) AttestShipmentTransition(ctx context.Context, actor int64, cmd entities.FulfillmentCommand) (applied bool, err error) {
	if !shipmentKey.MatchString(cmd.SourceKey) || cmd.Evidence != "" {
		return false, entities.ErrInvalidValue
	}
	switch cmd.Action {
	case entities.FulfillmentApprove, entities.FulfillmentPick, entities.FulfillmentPack:
	default:
		cmd.Evidence = cmd.SourceKey
	}
	if err = cmd.Validate(); err != nil {
		return false, err
	}
	err = m.shipment(ctx, actor, cmd.BrandID, cmd.BrandOrderID, ordersFulfill, func(repo shipmentTx, _ ManagementTx, suspended bool) error {
		if suspended && !allowedWhileSuspended(cmd.Action) {
			return ErrForbidden
		}
		applied, err = repo.AttestTransition(ctx, actor, cmd)
		return err
	})
	return applied && err == nil, err
}

func (m *Management) ResolveShipmentLegacy(ctx context.Context, actor int64, cmd entities.LegacyFulfillmentResolution) (applied bool, err error) {
	if !shipmentKey.MatchString(cmd.Evidence) {
		return false, entities.ErrInvalidValue
	}
	if err = cmd.Validate(); err != nil {
		return false, err
	}
	err = m.shipment(ctx, actor, cmd.BrandID, cmd.BrandOrderID, inventoryReconcile, func(repo shipmentTx, _ ManagementTx, _ bool) error {
		applied, err = repo.ResolveVerifiedLegacy(ctx, actor, cmd)
		return err
	})
	return applied && err == nil, err
}

func (m *Management) ShipmentRecipient(ctx context.Context, actor, brand, order, version int64, key string) (recipient Recipient, err error) {
	if key != "" && (version <= 0 || !shipmentKey.MatchString(key)) {
		return recipient, entities.ErrInvalidValue
	}
	err = m.shipment(ctx, actor, brand, order, ordersFulfill, func(repo shipmentTx, _ ManagementTx, suspended bool) error {
		if suspended {
			return ErrForbidden
		}
		recipient, err = repo.RecipientAccess(ctx, actor, order, version, key)
		return err
	})
	return
}
