package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"srez/internal/entities"
	"srez/internal/usecase"
)

func shipmentLane(ctx context.Context, o fulfillmentOrder) (bool, bool) {
	synthetic, _ := ctx.Value(syntheticFulfillmentKey{}).(bool)
	if synthetic {
		return true, o.SyntheticDatabase && o.Demo && o.Sandbox
	}
	// The current payment integration cannot authorize real-world shipments.
	return false, false
}

func (t *managementTx) ShipmentView(ctx context.Context, id int64, operate, suspended bool) (view usecase.ShipmentView, err error) {
	state, err := t.BrandFulfillment(ctx, id)
	if err != nil {
		return view, err
	}
	view.State, view.Version, view.Returned = state.State, state.Version, state.Returned
	view.Actions = []entities.FulfillmentAction{}
	view.Events = []usecase.FulfillmentEvent{}
	var shipment usecase.Shipment
	err = t.tx.GetContext(ctx, &shipment, "SELECT carrier,tracking,version FROM brand_shipments WHERE brand_order_id=$1", id)
	if err == nil {
		view.Shipment = &shipment
	} else if !errors.Is(err, sql.ErrNoRows) {
		return view, err
	}
	err = t.tx.SelectContext(ctx, &view.Events, `
 SELECT action,state,provenance,created_at FROM (
 SELECT f.action,f.state,COALESCE(e.provenance,'internal') AS provenance,f.created_at,f.source_key AS event_id
 FROM brand_fulfillment_events f LEFT JOIN fulfillment_operator_evidence e ON e.id=f.source_key WHERE f.brand_order_id=$1
 UNION ALL
 SELECT e.action,'',e.provenance,e.recorded_at,e.id FROM fulfillment_operator_evidence e
 JOIN shipment_metadata_events m ON m.evidence_id=e.id WHERE e.brand_order_id=$1
 UNION ALL
 SELECT l.reason,'',e.provenance,l.resolved_at,l.source_key FROM legacy_fulfillment_resolutions l
 JOIN fulfillment_operator_evidence e ON e.id::text=l.evidence AND e.brand_order_id=$1
 JOIN brand_orders bo ON bo.id=e.brand_order_id AND bo.order_id=l.order_id AND bo.brand_id=l.brand_id
 ) events ORDER BY created_at DESC,event_id DESC LIMIT 50`, id)
	if err != nil || !operate || state.Returned {
		return view, err
	}
	order, err := t.lockFulfillmentOrder(ctx, id)
	if err != nil {
		return view, err
	}
	synthetic, allowed := shipmentLane(ctx, order)
	if !allowed {
		return view, nil
	}
	finance, err := t.fulfillmentFinance(ctx, order, synthetic)
	if err != nil {
		return view, err
	}
	if !suspended && finance == "clear" && order.Delivery && state.Synthetic == synthetic &&
		(state.State == entities.FulfillmentReady || state.State == entities.FulfillmentPicking) {
		err = t.fulfillmentInventory(ctx, order.ID, 0, "allocated", "", "", false)
		if err != nil && !errors.Is(err, usecase.ErrFulfillmentIneligible) {
			return view, err
		}
		view.CanSetShipment, view.CanAccessRecipient = err == nil, err == nil
	}
	for _, action := range []entities.FulfillmentAction{
		entities.FulfillmentApprove, entities.FulfillmentPick, entities.FulfillmentPack, entities.FulfillmentHandover,
		entities.FulfillmentDeliver, entities.FulfillmentReportException, entities.FulfillmentReceiveReturn, entities.FulfillmentCancel,
	} {
		if _, err := state.State.Transition(action); err != nil {
			continue
		}
		if suspended && action != entities.FulfillmentDeliver && action != entities.FulfillmentReportException && action != entities.FulfillmentReceiveReturn && action != entities.FulfillmentCancel {
			continue
		}
		switch action {
		case entities.FulfillmentApprove, entities.FulfillmentPick, entities.FulfillmentPack, entities.FulfillmentHandover:
			if finance != "clear" || !order.Delivery || ((action == entities.FulfillmentPack || action == entities.FulfillmentHandover) && view.Shipment == nil) {
				continue
			}
			if err := t.fulfillmentInventory(ctx, order.ID, 0, "allocated", "", "", false); err != nil {
				if errors.Is(err, usecase.ErrFulfillmentIneligible) {
					continue
				}
				return view, err
			}
		case entities.FulfillmentCancel:
			if finance != "refunded" && !((order.Status == "cancelled" || order.Status == "expired") && finance == "none") {
				continue
			}
			if err := t.fulfillmentInventory(ctx, order.ID, 0, "allocated", "", "", true); err != nil {
				if errors.Is(err, usecase.ErrFulfillmentIneligible) {
					continue
				}
				return view, err
			}
		}
		view.Actions = append(view.Actions, action)
	}
	return view, nil
}

func (t *managementTx) attestShipment(ctx context.Context, key string, actor, order int64, action string) error {
	_, err := t.tx.ExecContext(ctx, `
 INSERT INTO fulfillment_operator_evidence(id,brand_order_id,actor_user_id,action,provenance)
 VALUES ($1,$2,$3,$4,'operator_attestation')`, key, order, actor, action)
	return fulfillmentConflict(err)
}

func (t *managementTx) SaveShipment(ctx context.Context, actor, id int64, s usecase.Shipment, key string) (bool, error) {
	order, err := t.lockFulfillmentOrder(ctx, id)
	if err != nil {
		return false, err
	}
	_, allowed := shipmentLane(ctx, order)
	if !allowed {
		return false, usecase.ErrFulfillmentIneligible
	}
	var exact bool
	err = t.tx.GetContext(ctx, &exact, `
 SELECT e.brand_order_id=$2 AND e.actor_user_id=$3 AND m.carrier=$4 AND m.tracking=$5 AND m.expected_version=$6
 FROM fulfillment_operator_evidence e JOIN shipment_metadata_events m ON m.evidence_id=e.id WHERE e.id=$1`,
		key, id, actor, s.Carrier, s.Tracking, s.Version)
	if err == nil {
		if exact {
			return false, nil
		}
		return false, usecase.ErrConflict
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	state, err := t.BrandFulfillment(ctx, id)
	if err != nil {
		return false, err
	}
	switch state.State {
	case entities.FulfillmentReady, entities.FulfillmentPicking:
	default:
		return false, usecase.ErrFulfillmentIneligible
	}
	synthetic, _ := shipmentLane(ctx, order)
	finance, err := t.fulfillmentFinance(ctx, order, synthetic)
	if err != nil {
		return false, err
	}
	if finance != "clear" || !order.Delivery {
		return false, usecase.ErrFulfillmentIneligible
	}
	if err = t.fulfillmentInventory(ctx, order.ID, actor, "allocated", "", "", false); err != nil {
		return false, err
	}
	var version int64
	err = t.tx.GetContext(ctx, &version, "SELECT version FROM brand_shipments WHERE brand_order_id=$1 FOR UPDATE", id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if version != s.Version {
		return false, usecase.ErrConflict
	}
	if err = t.attestShipment(ctx, key, actor, id, "shipment_metadata"); err != nil {
		return false, err
	}
	if version == 0 {
		_, err = t.tx.ExecContext(ctx, "INSERT INTO brand_shipments(brand_order_id,carrier,tracking,version) VALUES($1,$2,$3,1)", id, s.Carrier, s.Tracking)
	} else {
		_, err = t.tx.ExecContext(ctx, "UPDATE brand_shipments SET carrier=$2,tracking=$3,version=version+1,updated_at=clock_timestamp() WHERE brand_order_id=$1", id, s.Carrier, s.Tracking)
	}
	if err != nil {
		return false, err
	}
	_, err = t.tx.ExecContext(ctx, "INSERT INTO shipment_metadata_events(evidence_id,carrier,tracking,expected_version) VALUES($1,$2,$3,$4)", key, s.Carrier, s.Tracking, s.Version)
	return err == nil, err
}

func (t *managementTx) AttestTransition(ctx context.Context, actor int64, cmd entities.FulfillmentCommand) (bool, error) {
	order, err := t.lockFulfillmentOrder(ctx, cmd.BrandOrderID)
	if err != nil {
		return false, err
	}
	if _, allowed := shipmentLane(ctx, order); !allowed {
		return false, usecase.ErrFulfillmentIneligible
	}
	var recorded bool
	err = t.tx.GetContext(ctx, &recorded, `
 SELECT brand_order_id=$2 AND actor_user_id=$3 AND action=$4 AND provenance='operator_attestation'
 FROM fulfillment_operator_evidence WHERE id=$1`, cmd.SourceKey, cmd.BrandOrderID, actor, cmd.Action)
	if err == nil {
		if !recorded {
			return false, usecase.ErrConflict
		}
		return t.ApplyFulfillment(ctx, actor, cmd)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if cmd.Action == entities.FulfillmentPack || cmd.Action == entities.FulfillmentHandover {
		var exists bool
		if err = t.tx.GetContext(ctx, &exists, "SELECT EXISTS(SELECT 1 FROM brand_shipments WHERE brand_order_id=$1)", cmd.BrandOrderID); err != nil {
			return false, err
		}
		if !exists {
			return false, usecase.ErrFulfillmentIneligible
		}
	}
	applied, err := t.ApplyFulfillment(ctx, actor, cmd)
	if err != nil || !applied {
		return false, err
	}
	err = t.attestShipment(ctx, cmd.SourceKey, actor, cmd.BrandOrderID, string(cmd.Action))
	return err == nil, err
}

func (t *managementTx) ResolveVerifiedLegacy(ctx context.Context, actor int64, cmd entities.LegacyFulfillmentResolution) (bool, error) {
	if _, err := t.lockFulfillmentOrder(ctx, cmd.BrandOrderID); err != nil {
		return false, err
	}
	var verified bool
	err := t.tx.GetContext(ctx, &verified, `
 SELECT EXISTS(SELECT 1 FROM fulfillment_operator_evidence WHERE id=$1 AND brand_order_id=$2
 AND actor_user_id=$3 AND variant_id=$4 AND action=$5 AND provenance='verified_disposition')`,
		cmd.Evidence, cmd.BrandOrderID, actor, cmd.VariantID, cmd.Reason)
	if err != nil {
		return false, err
	}
	if !verified {
		return false, usecase.ErrFulfillmentIneligible
	}
	return t.resolveLegacyFulfillment(ctx, actor, cmd)
}

func (t *managementTx) RecipientAccess(ctx context.Context, actor, id, version int64, key string) (recipient usecase.Recipient, err error) {
	order, err := t.lockFulfillmentOrder(ctx, id)
	if err != nil {
		return recipient, err
	}
	synthetic, allowed := shipmentLane(ctx, order)
	if !allowed {
		return recipient, usecase.ErrFulfillmentIneligible
	}
	state, err := t.BrandFulfillment(ctx, id)
	if err != nil {
		return recipient, err
	}
	if state.Synthetic != synthetic || (state.State != entities.FulfillmentReady && state.State != entities.FulfillmentPicking) {
		return recipient, usecase.ErrFulfillmentIneligible
	}
	finance, err := t.fulfillmentFinance(ctx, order, synthetic)
	if err != nil {
		return recipient, err
	}
	if finance != "clear" || !order.Delivery {
		return recipient, usecase.ErrFulfillmentIneligible
	}
	if err = t.fulfillmentInventory(ctx, order.ID, actor, "allocated", "", "", false); err != nil {
		return recipient, err
	}
	if key != "" {
		if version != state.Version {
			return recipient, usecase.ErrConflict
		}
		var replay struct {
			Match   bool `db:"match"`
			Current bool `db:"current"`
		}
		err = t.tx.GetContext(ctx, &replay, `SELECT brand_order_id=$2 AND actor_user_id=$3 AND fulfillment_version=$4 AS match,
 created_at>clock_timestamp()-interval '10 minutes' AS current
 FROM fulfillment_recipient_audit WHERE source_key=$1`, key, id, actor, version)
		if err == nil {
			if !replay.Match {
				return recipient, usecase.ErrConflict
			}
			if !replay.Current {
				return recipient, usecase.ErrForbidden
			}
			return recipient, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return recipient, err
		}
		_, err = t.tx.ExecContext(ctx, `INSERT INTO fulfillment_recipient_audit(brand_order_id,actor_user_id,fulfillment_version,event,source_key)
 VALUES ($1,$2,$3,'authorized',$4)`, id, actor, version, key)
		return recipient, fulfillmentConflict(err)
	}
	var granted bool
	err = t.tx.GetContext(ctx, &granted, `SELECT EXISTS(SELECT 1 FROM fulfillment_recipient_audit
 WHERE brand_order_id=$1 AND actor_user_id=$2 AND fulfillment_version=$3 AND event='authorized'
 AND created_at>clock_timestamp()-interval '10 minutes')`, id, actor, state.Version)
	if err != nil {
		return recipient, err
	}
	if !granted {
		return recipient, usecase.ErrForbidden
	}
	err = t.tx.GetContext(ctx, &recipient, `SELECT recipient_name,phone,region,city,street,house,building,structure,apartment,postal_code
 FROM order_delivery_snapshots WHERE order_id=$1`, order.ID)
	if err != nil {
		return recipient, err
	}
	_, err = t.tx.ExecContext(ctx, `INSERT INTO fulfillment_recipient_audit(brand_order_id,actor_user_id,fulfillment_version,event)
 VALUES ($1,$2,$3,'viewed')`, id, actor, state.Version)
	return recipient, err
}
