package postgresql

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"srez/internal/integration"
	"srez/internal/usecase"
)

const crmSnapshotScope = `s.brand_id=$1 AND s.connection_id=$2 AND s.config_generation=$3
    AND s.credential_generation=$4 AND s.archived_at IS NULL`

func (q *CRMQueue) Snapshots(ctx context.Context, actor, brand, connection, before int64, limit int) (snapshots []usecase.CRMSnapshot, err error) {
	snapshots = make([]usecase.CRMSnapshot, 0)
	err = q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		c, err := t.Connection(ctx, connection)
		if err != nil {
			return err
		}
		if c.State != usecase.CRMActive {
			return nil
		}
		return t.tx.SelectContext(ctx, &snapshots, `SELECT s.id,s.job_id,s.started_at,s.finished_at,s.product_count,s.offer_count
            FROM crm_snapshots s WHERE `+crmSnapshotScope+` AND ($5=0 OR s.id<$5) ORDER BY s.id DESC LIMIT $6`,
			brand, connection, c.ConfigGeneration, c.CredentialGeneration, before, min(limit, usecase.CRMListSize))
	})
	return
}

func (q *CRMQueue) Assortment(ctx context.Context, actor, brand, connection, snapshot int64, filter usecase.CRMSnapshotFilter) (data usecase.CRMAssortment, err error) {
	data.Items = make([]usecase.CRMSnapshotItem, 0)
	data.Stock = make([]usecase.CRMItemStock, 0)
	err = q.crm.WithinCRMBrand(ctx, brand, actor, func(store usecase.CRMTx) error {
		t := store.(*crmTx)
		c, err := t.Connection(ctx, connection)
		if err != nil {
			return err
		}
		if c.State != usecase.CRMActive {
			return usecase.ErrResourceHidden
		}
		var id int64
		if err := t.tx.GetContext(ctx, &id, `SELECT s.id FROM crm_snapshots s WHERE `+crmSnapshotScope+` AND s.id=$5`,
			brand, connection, c.ConfigGeneration, c.CredentialGeneration, snapshot); err != nil {
			return crmJobLookup(err)
		}
		data.Currency = c.Settings.Currency
		if err := t.tx.SelectContext(ctx, &data.Items, `SELECT o.external_id,o.parent_external_id,o.kind,p.name AS product_name,
                o.name,COALESCE(NULLIF(o.sku,''),p.sku,'') AS sku,COALESCE(o.size,'') AS size,COALESCE(o.color,'') AS color,
                (o.archived OR p.archived) AS archived,o.price_minor::text AS price_minor,o.price_state,o.observed_at
            FROM crm_observations o JOIN crm_observations p
                ON (p.brand_id,p.connection_id,p.snapshot_id,p.external_id)=
                   (o.brand_id,o.connection_id,o.snapshot_id,o.parent_external_id) AND p.kind='product'
            WHERE o.brand_id=$1 AND o.connection_id=$2 AND o.snapshot_id=$3 AND o.kind IN ('variant','standalone')
                AND ($4='' OR strpos(lower(p.name || ' ' || o.name || ' ' || COALESCE(o.sku,'') || ' ' || COALESCE(p.sku,'')),lower($4))>0)
                AND ($5='' OR (o.archived OR p.archived)=($5='archived'))
            ORDER BY o.external_id,o.kind OFFSET $6 LIMIT $7`, brand, connection, snapshot, filter.Query,
			filter.Archive, filter.Offset, usecase.CRMListSize+1); err != nil {
			return err
		}
		if len(data.Items) > usecase.CRMListSize {
			data.Items = data.Items[:usecase.CRMListSize]
			data.NextPage = true
		}
		if len(data.Items) == 0 {
			return nil
		}
		ids := make([]string, len(data.Items))
		for i, item := range data.Items {
			ids[i] = item.ID
		}
		return t.tx.SelectContext(ctx, &data.Stock, `SELECT external_id,offer_kind,store_id,name AS store_name,
                quantity::text AS quantity,quantity_kind,stock_state
            FROM crm_observations WHERE brand_id=$1 AND connection_id=$2 AND snapshot_id=$3
                AND kind='stock' AND external_id=ANY($4) ORDER BY external_id,store_id`, brand, connection, snapshot, pq.Array(ids))
	})
	return
}

type crmObservation struct {
	Kind         string                   `json:"kind"`
	ID           integration.ExternalID   `json:"external_id"`
	Store        integration.ExternalID   `json:"store_id"`
	Parent       integration.ExternalID   `json:"parent_external_id,omitempty"`
	OfferKind    integration.OfferKind    `json:"offer_kind,omitempty"`
	Name         string                   `json:"name"`
	SKU          string                   `json:"sku"`
	Description  string                   `json:"description"`
	Color        string                   `json:"color"`
	Size         string                   `json:"size"`
	Archived     *bool                    `json:"archived"`
	Updated      *time.Time               `json:"provider_updated_at"`
	Observed     time.Time                `json:"observed_at"`
	PriceMinor   *int64                   `json:"price_minor"`
	PriceState   integration.PriceState   `json:"price_state,omitempty"`
	PriceOrigin  integration.PriceOrigin  `json:"price_origin,omitempty"`
	Quantity     *integration.Decimal     `json:"quantity"`
	QuantityKind integration.QuantityKind `json:"quantity_kind,omitempty"`
	StockState   integration.StockState   `json:"stock_state,omitempty"`
}

type crmObservationAttribute struct {
	Kind     integration.OfferKind  `json:"offer_kind"`
	ID       integration.ExternalID `json:"external_id"`
	Position int                    `json:"position"`
	Key      integration.ExternalID `json:"attribute_id"`
	Name     string                 `json:"name"`
	Value    string                 `json:"value"`
}

func (q *CRMQueue) SaveSnapshot(ctx context.Context, lease CRMJob, snapshot integration.Snapshot) error {
	if snapshot.Identity.Provider != integration.MoySklad || len(snapshot.AdapterVersion) == 0 || len(snapshot.AdapterVersion) > 64 {
		return usecase.ErrCRMInvalidSnapshot
	}
	rows, attributes, productCount, offerCount, err := crmSnapshotRows(snapshot)
	if err != nil {
		return err
	}
	_, err = q.Complete(ctx, lease, func(ctx context.Context, tx sqlx.ExtContext, job CRMJob) error {
		var id int64
		err := sqlx.GetContext(ctx, tx, &id, `INSERT INTO crm_snapshots
            (brand_id,connection_id,job_id,config_generation,credential_generation,contract_version,
             adapter_version,store_ids,price_type_id,currency_id,started_at,finished_at,product_count,offer_count)
            VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
			job.BrandID, job.ConnectionID, job.ID, job.ConfigGeneration, job.CredentialGeneration,
			snapshot.AdapterVersion, pq.Array(snapshot.Identity.Stores), snapshot.PriceType, snapshot.CurrencyID,
			snapshot.StartedAt, snapshot.FinishedAt, productCount, offerCount)
		if err != nil {
			return err
		}
		if err = insertCRMRows(ctx, tx, job, id, rows, `INSERT INTO crm_observations
            (brand_id,connection_id,snapshot_id,kind,external_id,store_id,parent_external_id,offer_kind,name,sku,
             description,color,size,archived,provider_updated_at,observed_at,price_minor,price_state,price_origin,
             quantity,quantity_kind,stock_state)
            SELECT $1,$2,$3,r.* FROM jsonb_to_recordset($4::jsonb) AS r(
                kind text,external_id text,store_id text,parent_external_id text,offer_kind text,name text,sku text,
                description text,color text,size text,archived boolean,provider_updated_at timestamptz,
                observed_at timestamptz,price_minor bigint,price_state text,price_origin text,
                quantity numeric,quantity_kind text,stock_state text)`); err != nil {
			return err
		}
		return insertCRMRows(ctx, tx, job, id, attributes, `INSERT INTO crm_observation_attributes
            (brand_id,connection_id,snapshot_id,offer_kind,external_id,position,attribute_id,name,value)
            SELECT $1,$2,$3,r.* FROM jsonb_to_recordset($4::jsonb) AS r(
                offer_kind text,external_id text,position smallint,attribute_id text,name text,value text)`)
	})
	return err
}

func insertCRMRows[T any](ctx context.Context, tx sqlx.ExtContext, job CRMJob, snapshotID int64, rows []T, query string) error {
	for batch := range slices.Chunk(rows, 400) {
		payload, err := json.Marshal(batch)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, query, job.BrandID, job.ConnectionID, snapshotID, string(payload)); err != nil {
			return err
		}
	}
	return nil
}

func crmSnapshotPages[T any](pages []integration.Page[T]) ([]T, bool) {
	if len(pages) == 0 {
		return nil, true
	}
	total := pages[0].Total
	if total <= 0 || total > 50000 || len(pages) > total {
		return nil, false
	}
	rows := make([]T, 0, total)
	for _, page := range pages {
		if page.Total != total || page.Offset != len(rows) || len(page.Rows) == 0 ||
			len(page.Rows) > page.Limit || len(page.Rows) > total-len(rows) {
			return nil, false
		}
		rows = append(rows, page.Rows...)
	}
	return rows, len(rows) == total
}

func crmSnapshotRows(snapshot integration.Snapshot) ([]crmObservation, []crmObservationAttribute, int, int, error) {
	invalid := usecase.ErrCRMInvalidSnapshot
	products, productOK := crmSnapshotPages(snapshot.Products)
	offers, offerOK := crmSnapshotPages(snapshot.Offers)
	stocks, stockOK := crmSnapshotPages(snapshot.Stock)
	stores := snapshot.Identity.Stores
	if !productOK || !offerOK || !stockOK || len(stores) == 0 || len(stores) > 20 ||
		snapshot.StartedAt.IsZero() || snapshot.FinishedAt.Before(snapshot.StartedAt) {
		return nil, nil, 0, 0, invalid
	}
	rows := make([]crmObservation, 0, len(products)+len(offers)+len(stocks))
	var attributes []crmObservationAttribute
	hasOffer := make(map[integration.ExternalID]bool, len(products))
	for _, p := range products {
		if _, seen := hasOffer[p.ID]; seen || p.ID == "" {
			return nil, nil, 0, 0, invalid
		}
		hasOffer[p.ID] = false
		row := crmObservation{Kind: "product", ID: p.ID, Name: p.Name, SKU: p.SKU,
			Description: p.Description, Archived: &p.Archived, Updated: &p.UpdatedAt, Observed: p.ObservedAt}
		row.setPrice(p.Price)
		rows = append(rows, row)
	}
	offerKinds := make(map[integration.ExternalID]integration.OfferKind, len(offers))
	for _, o := range offers {
		_, parentExists := hasOffer[o.ParentID]
		if !parentExists || offerKinds[o.ID] != "" || o.ID == "" ||
			(o.Kind != integration.Variant && o.Kind != integration.Standalone) || len(o.Attributes) > 64 {
			return nil, nil, 0, 0, invalid
		}
		hasOffer[o.ParentID] = true
		offerKinds[o.ID] = o.Kind
		row := crmObservation{Kind: string(o.Kind), ID: o.ID, Parent: o.ParentID, Name: o.Name, SKU: o.SKU,
			Description: o.Description, Archived: &o.Archived, Color: o.Color, Size: o.Size,
			Updated: &o.UpdatedAt, Observed: o.ObservedAt}
		row.setPrice(o.Price)
		rows = append(rows, row)
		for index, attr := range o.Attributes {
			attributes = append(attributes, crmObservationAttribute{o.Kind, o.ID, index, attr.ID, attr.Name, attr.Value})
		}
	}
	for _, present := range hasOffer {
		if !present {
			return nil, nil, 0, 0, invalid
		}
	}
	if !appendCRMStock(&rows, stocks, stores, offerKinds, snapshot.Identity.StoreNames) {
		return nil, nil, 0, 0, invalid
	}
	return rows, attributes, len(products), len(offers), nil
}

func (r *crmObservation) setPrice(price integration.Price) {
	r.PriceState, r.PriceOrigin = price.State, price.Origin
	if price.Money != nil {
		r.PriceMinor = &price.Money.MinorUnits
	}
}

func appendCRMStock(rows *[]crmObservation, stocks []integration.StockObservation, stores []integration.ExternalID,
	offers map[integration.ExternalID]integration.OfferKind, storeNames map[integration.ExternalID]string) bool {
	type stockKey struct{ offer, store integration.ExternalID }
	seen := make(map[stockKey]bool, len(stocks))
	var allocated int
	for _, s := range stocks {
		kind, known := offers[s.OfferID]
		key := stockKey{s.OfferID, s.StoreID}
		if !known || kind != s.OfferKind || s.Kind != integration.FreeStock || seen[key] {
			return false
		}
		seen[key] = true
		store := s.StoreID
		if store == "" && s.State == integration.StockUnallocated {
			store = "unallocated"
		} else if slices.Contains(stores, store) && s.State != integration.StockUnallocated {
			allocated++
		} else {
			return false
		}
		*rows = append(*rows, crmObservation{Kind: "stock", ID: s.OfferID, OfferKind: s.OfferKind, Store: store, Name: storeNames[s.StoreID],
			Observed: s.ObservedAt, Quantity: s.Quantity, QuantityKind: s.Kind, StockState: s.State})
	}
	return allocated == len(offers)*len(stores)
}
