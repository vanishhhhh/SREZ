package entities

import "testing"

func TestFulfillmentStateMachine(t *testing.T) {
	state := FulfillmentAwaiting
	for _, transition := range []struct {
		action FulfillmentAction
		want   FulfillmentState
	}{
		{FulfillmentApprove, FulfillmentReady},
		{FulfillmentPick, FulfillmentPicking},
		{FulfillmentPack, FulfillmentPacked},
		{FulfillmentHandover, FulfillmentHandedOver},
		{FulfillmentReportException, FulfillmentException},
		{FulfillmentDeliver, FulfillmentDelivered},
		{FulfillmentReceiveReturn, FulfillmentDelivered},
	} {
		next, err := state.Transition(transition.action)
		if err != nil || next != transition.want {
			t.Fatalf("%s + %s: %s %v", state, transition.action, next, err)
		}
		state = next
	}
	for _, invalid := range []struct {
		state  FulfillmentState
		action FulfillmentAction
	}{
		{FulfillmentAwaiting, FulfillmentHandover},
		{FulfillmentReady, FulfillmentPack},
		{FulfillmentPicking, FulfillmentReceiveReturn},
		{FulfillmentHandedOver, FulfillmentCancel},
		{FulfillmentDelivered, FulfillmentHandover},
		{FulfillmentCancelled, FulfillmentApprove},
	} {
		if _, err := invalid.state.Transition(invalid.action); err != ErrInvalidTransition {
			t.Fatalf("unexpected transition: %+v %v", invalid, err)
		}
	}
}
