package postgresql

import "context"

func SyntheticFulfillmentTestContext(ctx context.Context) context.Context {
	return context.WithValue(ctx, syntheticFulfillmentKey{}, true)
}
