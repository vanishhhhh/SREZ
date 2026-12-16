package integration

import "context"

type StoreOption struct {
	ID   ExternalID `json:"id"`
	Name string     `json:"name"`
}

type PortalSettings struct {
	Category    *int64 `json:"category_id"`
	Stage       string `json:"stage_id"`
	KeyField    string `json:"key_field"`
	Responsible int64  `json:"responsible_id"`
}
type PortalStage struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type Funnel struct {
	ID     int64         `json:"id"`
	Name   string        `json:"name"`
	Stages []PortalStage `json:"stages"`
}
type ConnectionOptions struct {
	VerifiedDomain string        `json:"-"`
	Funnels        []Funnel      `json:"funnels,omitempty"`
	Fields         []string      `json:"fields,omitempty"`
	Account        AccountID     `json:"-"`
	Stores         []StoreOption `json:"stores"`
	PriceTypes     []PriceType   `json:"price_types"`
	RUBCurrencies  []ExternalID  `json:"rub_currency_ids"`
}

type ConnectionDiscovery interface {
	Discover(context.Context, Credentials) (ConnectionOptions, error)
}
