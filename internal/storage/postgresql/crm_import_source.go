package postgresql

import (
	"context"
	"database/sql"
	"errors"

	"github.com/lib/pq"

	"srez/internal/usecase"
)

type moyskladImportSource struct {
	tx    *crmTx
	scope usecase.ImportScope
	conn  usecase.CRMConnection
}

func (s moyskladImportSource) Products(ctx context.Context, after string) ([]usecase.ImportProduct, string, error) {
	type productRow struct {
		ID          string
		Name        string
		Description string
		SKU         string
		Archived    bool
		Price       *int64 `db:"price_minor"`
		PriceState  string `db:"price_state"`
		ExistingID  int64  `db:"product_id"`
		MappedChild bool   `db:"mapped_child"`
	}
	var rows []productRow
	err := s.tx.tx.SelectContext(ctx, &rows, `
        SELECT p.external_id AS id,COALESCE(p.name,'') AS name,COALESCE(p.description,'') AS description,
            COALESCE(p.sku,'') AS sku,COALESCE(p.archived,false) AS archived,p.price_minor,
            COALESCE(p.price_state,'missing') AS price_state,COALESCE(m.product_id,0) AS product_id,
            EXISTS (SELECT 1 FROM crm_external_ids mapped WHERE
                (mapped.brand_id,mapped.provider,mapped.external_account_id,mapped.kind,mapped.external_id)=
                (p.brand_id,$4::text,$5::uuid,'standalone',p.external_id)) AS mapped_child
        FROM crm_observations p LEFT JOIN crm_external_ids m ON
            (m.brand_id,m.provider,m.external_account_id,m.kind,m.external_id)=
            (p.brand_id,$4::text,$5::uuid,'product',p.external_id)
        WHERE (p.brand_id,p.connection_id,p.snapshot_id,p.kind)=($1,$2,$3,'product')
          AND p.external_id>$6
        ORDER BY p.external_id LIMIT $7`, s.scope.Brand, s.scope.Connection, s.scope.Snapshot,
		s.conn.Provider, s.conn.Account, after, usecase.ImportBatchSize+1)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > usecase.ImportBatchSize {
		rows = rows[:usecase.ImportBatchSize]
		next = rows[len(rows)-1].ID
	}
	products := make([]usecase.ImportProduct, len(rows))
	positions := make(map[string]int, len(rows))
	ids := make([]string, len(rows))
	for i, row := range rows {
		products[i] = usecase.ImportProduct{
			ID: row.ID, Name: row.Name, Description: row.Description, SKU: row.SKU, Archived: row.Archived,
			Currency: string(s.conn.Settings.Currency), ExistingID: row.ExistingID, MappedChild: row.MappedChild,
			Price:    usecase.ImportPrice{Minor: row.Price, State: row.PriceState},
			Variants: []usecase.ImportVariant{},
		}
		ids[i], positions[row.ID] = row.ID, i
	}
	if len(ids) == 0 {
		return products, next, nil
	}
	type variantRow struct {
		Parent     string
		ID         string
		Color      string
		Size       string
		SKU        string
		Archived   bool
		Conflict   bool
		Mapped     bool
		Price      *int64 `db:"price_minor"`
		PriceState string `db:"price_state"`
	}
	var offers []variantRow
	err = s.tx.tx.SelectContext(ctx, &offers, `
        SELECT parents.id AS parent,o.external_id AS id,COALESCE(o.color,'') AS color,
            COALESCE(o.size,'') AS size,COALESCE(o.sku,'') AS sku,COALESCE(o.archived,false) AS archived,
            o.price_minor,COALESCE(o.price_state,'missing') AS price_state,
            EXISTS (SELECT 1 FROM crm_external_ids m WHERE
                (m.brand_id,m.provider,m.external_account_id,m.kind,m.external_id)=
                ($1,$5::text,$6::uuid,o.kind,o.external_id)) AS mapped,
            EXISTS (SELECT 1 FROM crm_observation_attributes a
                WHERE (a.brand_id,a.connection_id,a.snapshot_id,a.offer_kind,a.external_id)=
                    ($1,$2,$3,o.kind,o.external_id)
                    AND lower(trim(a.name)) IN ('color','colour','цвет','size','размер') AND a.value<>''
                GROUP BY (lower(trim(a.name)) IN ('color','colour','цвет'))
                HAVING count(DISTINCT a.value)>1) AS conflict
        FROM unnest($4::text[]) parents(id)
        CROSS JOIN LATERAL (
            SELECT * FROM crm_observations x
            WHERE (x.brand_id,x.connection_id,x.snapshot_id,x.parent_external_id)=($1,$2,$3,parents.id)
                AND x.kind='variant'
            ORDER BY COALESCE(x.archived,false),x.external_id LIMIT $7
        ) o
        ORDER BY parents.id,COALESCE(o.archived,false),o.external_id`,
		s.scope.Brand, s.scope.Connection, s.scope.Snapshot, pq.Array(ids), s.conn.Provider, s.conn.Account,
		usecase.ImportVariantLimit+1)
	if err != nil {
		return nil, "", err
	}
	for _, row := range offers {
		p := &products[positions[row.Parent]]
		p.MappedChild = p.MappedChild || row.Mapped
		// Active variants sort first. The extra row detects overflow without
		// loading an unbounded archived history or cutting off active sizes.
		p.ArchivedVariants = p.ArchivedVariants || row.Archived
		if len(p.Variants) == usecase.ImportVariantLimit {
			p.OverLimit = !row.Archived
			continue
		}
		p.Variants = append(p.Variants, usecase.ImportVariant{
			ID: row.ID, Color: row.Color, Size: row.Size, SKU: row.SKU, Archived: row.Archived,
			Conflict: row.Conflict, Price: usecase.ImportPrice{Minor: row.Price, State: row.PriceState},
		})
	}
	return products, next, nil
}

func requireImportSnapshot(ctx context.Context, tx *crmTx, scope usecase.ImportScope, conn usecase.CRMConnection) error {
	if conn.State != usecase.CRMActive {
		return usecase.ErrConflict
	}
	var id int64
	err := tx.tx.GetContext(ctx, &id, `SELECT s.id FROM crm_snapshots s WHERE `+crmSnapshotScope+
		` AND s.id=$5 FOR SHARE`, scope.Brand, scope.Connection, conn.ConfigGeneration,
		conn.CredentialGeneration, scope.Snapshot)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrResourceHidden
	}
	return err
}
