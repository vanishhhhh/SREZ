package entities

import "regexp"

type FulfillmentState string
type FulfillmentAction string

const (
	FulfillmentAwaiting   FulfillmentState = "awaiting"
	FulfillmentReady      FulfillmentState = "ready"
	FulfillmentPicking    FulfillmentState = "picking"
	FulfillmentPacked     FulfillmentState = "ready_for_shipment"
	FulfillmentHandedOver FulfillmentState = "handed_over"
	FulfillmentDelivered  FulfillmentState = "delivered"
	FulfillmentCancelled  FulfillmentState = "cancelled"
	FulfillmentException  FulfillmentState = "exception"

	FulfillmentApprove         FulfillmentAction = "approve"
	FulfillmentPick            FulfillmentAction = "pick"
	FulfillmentPack            FulfillmentAction = "pack"
	FulfillmentHandover        FulfillmentAction = "handover"
	FulfillmentDeliver         FulfillmentAction = "deliver"
	FulfillmentReportException FulfillmentAction = "report_exception"
	FulfillmentCancel          FulfillmentAction = "cancel"
	FulfillmentReceiveReturn   FulfillmentAction = "receive_return"
)

var fulfillmentEvidence = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$`)

type FulfillmentCommand struct {
	BrandID, BrandOrderID, ExpectedVersion int64
	SourceKey, Evidence                    string
	Action                                 FulfillmentAction
}

func (c FulfillmentCommand) Validate() error {
	if c.BrandID <= 0 || c.BrandOrderID <= 0 || c.ExpectedVersion < 0 || !inventorySource.MatchString(c.SourceKey) {
		return ErrInvalidValue
	}
	switch c.Action {
	case FulfillmentApprove, FulfillmentPick, FulfillmentPack:
		if c.Evidence == "" {
			return nil
		}
	case FulfillmentHandover, FulfillmentDeliver, FulfillmentReportException, FulfillmentCancel, FulfillmentReceiveReturn:
		if fulfillmentEvidence.MatchString(c.Evidence) {
			return nil
		}
	}
	return ErrInvalidValue
}

func (s FulfillmentState) Transition(action FulfillmentAction) (FulfillmentState, error) {
	switch {
	case s == FulfillmentAwaiting && action == FulfillmentApprove:
		return FulfillmentReady, nil
	case s == FulfillmentReady && action == FulfillmentPick:
		return FulfillmentPicking, nil
	case s == FulfillmentPicking && action == FulfillmentPack:
		return FulfillmentPacked, nil
	case s == FulfillmentPacked && action == FulfillmentHandover:
		return FulfillmentHandedOver, nil
	case (s == FulfillmentHandedOver || s == FulfillmentException) && action == FulfillmentDeliver:
		return FulfillmentDelivered, nil
	case s == FulfillmentHandedOver && action == FulfillmentReportException:
		return FulfillmentException, nil
	case s.unshipped() && action == FulfillmentCancel:
		return FulfillmentCancelled, nil
	case (s == FulfillmentHandedOver || s == FulfillmentDelivered || s == FulfillmentException) && action == FulfillmentReceiveReturn:
		return s, nil
	}
	return s, ErrInvalidTransition
}

func (s FulfillmentState) unshipped() bool {
	return s == FulfillmentAwaiting || s == FulfillmentReady || s == FulfillmentPicking || s == FulfillmentPacked
}

type LegacyFulfillmentResolution struct {
	BrandID, BrandOrderID, VariantID int64
	SourceKey, Reason, Evidence      string
}

func (r LegacyFulfillmentResolution) Validate() error {
	if r.BrandID <= 0 || r.BrandOrderID <= 0 || r.VariantID <= 0 || !inventorySource.MatchString(r.SourceKey) ||
		(r.Reason != "verified_handover" && r.Reason != "verified_other_resolution") || !fulfillmentEvidence.MatchString(r.Evidence) {
		return ErrInvalidValue
	}
	return nil
}

type FulfillmentStatus struct {
	State     FulfillmentState `db:"state"`
	Version   int64            `db:"version"`
	Synthetic bool             `db:"synthetic"`
	Returned  bool             `db:"returned"`
}
