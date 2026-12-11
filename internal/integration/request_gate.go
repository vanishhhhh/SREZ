package integration

import (
	"context"
	"time"
)

// The durable reservation must cover both the request and its possible cooldown.
const (
	ProviderRequestWindow = 24 * time.Second
	MaxProviderCooldown   = time.Hour
)

// RequestGate authorizes a single provider call after local throttling. Its
// release function receives any account-wide cooldown advertised by the provider.
// The account is empty until discovered through a validated provider response.
type RequestGate func(context.Context, AccountID) (release func(time.Duration), err error)

type requestGateKey struct{}

func WithRequestGate(ctx context.Context, gate RequestGate) context.Context {
	return context.WithValue(ctx, requestGateKey{}, gate)
}

func OpenRequestGate(ctx context.Context, account AccountID) (func(time.Duration), error) {
	if gate, ok := ctx.Value(requestGateKey{}).(RequestGate); ok {
		return gate(ctx, account)
	}
	return nil, ctx.Err()
}
