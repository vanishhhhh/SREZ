package integration

import "context"

type StoreOption struct {
	ID   ExternalID `json:"id"`
	Name string     `json:"name"`
}

type ConnectionOptions struct {
	Account       AccountID     `json:"-"`
	Stores        []StoreOption `json:"stores"`
	PriceTypes    []PriceType   `json:"price_types"`
	RUBCurrencies []ExternalID  `json:"rub_currency_ids"`
}

type ConnectionDiscovery interface {
	Discover(context.Context, Credentials) (ConnectionOptions, error)
}
