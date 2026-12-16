package postgresql

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jmoiron/sqlx"

	"srez/internal/entities"
	"srez/internal/integration"
	"srez/internal/usecase"
)

type CRMImports struct{ crm *CRM }

func NewCRMImports(db *sqlx.DB) *CRMImports { return &CRMImports{crm: NewCRM(db)} }

type importRow struct {
	ID         int64
	Revision   string
	State      string
	Preview    json.RawMessage
	Selection  json.RawMessage
	ExpiresAt  sql.NullTime `db:"expires_at"`
	Config     int64        `db:"config_generation"`
	Credential int64        `db:"credential_generation"`
}

const importScopeSQL = "brand_id=$1 AND connection_id IS NOT DISTINCT FROM NULLIF($2::bigint,0) " +
	"AND snapshot_id IS NOT DISTINCT FROM NULLIF($3::bigint,0) AND actor_id=$4 AND id=$5 AND file_import=$6"

func loadImport(ctx context.Context, tx *crmTx, scope usecase.ImportScope, id int64) (importRow, error) {
	var r importRow
	err := tx.tx.GetContext(ctx, &r, `SELECT id,revision,state,preview,selection,expires_at,
		COALESCE(config_generation,0) AS config_generation,COALESCE(credential_generation,0) AS credential_generation
		FROM product_import_sessions WHERE `+importScopeSQL+
		` AND expires_at>clock_timestamp() FOR UPDATE`, scope.Brand, scope.Connection, scope.Snapshot, scope.Actor, id, scope.File)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	return r, err
}

func (r importRow) view(ctx context.Context, tx *crmTx) (usecase.ImportSession, error) {
	out := usecase.ImportSession{ID: r.ID, Revision: r.Revision, ExpiresAt: r.ExpiresAt.Time}
	if r.State != "preview" {
		results := make([]usecase.ImportResult, 0)
		err := tx.tx.SelectContext(ctx, &results, `SELECT i.item,i.name,i.state,i.code,p.id AS product_id,
			COALESCE((s.preview->'items'->i.item->'product'->>'source_row')::integer,0) AS source_row
            FROM product_import_results i LEFT JOIN products p ON (p.brand_id,p.id)=(i.brand_id,i.product_id)
			JOIN product_import_sessions s ON (s.brand_id,s.id)=(i.brand_id,i.session_id)
            WHERE i.brand_id=$1 AND i.session_id=$2 ORDER BY i.item`, tx.brandID, r.ID)
		if err != nil {
			return out, err
		}
		job := usecase.ImportJob{State: r.State, Total: len(results), Results: results}
		for _, result := range results {
			if result.State != "queued" && result.State != "excluded" {
				job.Done++
			}
			if result.State == "excluded" {
				job.Total--
			}
		}
		out.Job = &job
		return out, nil
	}
	if err := json.Unmarshal(r.Preview, &out.Preview); err != nil {
		return out, err
	}
	for i := range out.Preview.Items {
		out.Preview.Items[i].Product.FileKeys = nil
	}
	return out, json.Unmarshal(r.Selection, &out.Selection)
}

func (r importRow) verify(ctx context.Context, tx *crmTx, scope usecase.ImportScope, conn usecase.CRMConnection) error {
	if scope.File {
		return nil
	}
	if r.Config != conn.ConfigGeneration || r.Credential != conn.CredentialGeneration {
		return usecase.ErrConflict
	}
	return requireImportSnapshot(ctx, tx, scope, conn)
}

func brandCanImport(brand *entities.Brand, file bool) bool {
	return brand.Status() == entities.BrandActive || file && brand.Status() == entities.BrandDraft
}

func (s *CRMImports) withOwner(ctx context.Context, scope usecase.ImportScope,
	fn func(*crmTx, *entities.Brand, usecase.CRMConnection) error) error {
	return s.crm.management.WithinBrand(ctx, scope.Brand, func(tx usecase.ManagementTx, brand *entities.Brand) error {
		if err := requireCRMOwner(ctx, tx, scope.Actor); err != nil {
			return err
		}
		t := &crmTx{managementTx: tx.(*managementTx), actor: scope.Actor}
		if scope.File {
			if scope.Connection != 0 || scope.Snapshot != 0 {
				return entities.ErrInvalidValue
			}
			return fn(t, brand, usecase.CRMConnection{})
		}
		conn, err := t.Connection(ctx, scope.Connection)
		if err != nil {
			return err
		}
		if conn.Provider != integration.MoySklad {
			return usecase.ErrResourceHidden
		}
		return fn(t, brand, conn)
	})
}

func importRevision(scope usecase.ImportScope, id int64, preview, selection json.RawMessage) string {
	sum := sha256.New()
	fmt.Fprintf(sum, "%d/%d/%d/%d/%d\n", scope.Brand, scope.Connection, scope.Snapshot, scope.Actor, id)
	if scope.File {
		sum.Write([]byte("file\n"))
	}
	sum.Write(preview)
	sum.Write([]byte{'\n'})
	sum.Write(selection)
	return hex.EncodeToString(sum.Sum(nil))
}

func (s *CRMImports) Preview(ctx context.Context, scope usecase.ImportScope, after string) (out usecase.ImportSession, err error) {
	err = s.withOwner(ctx, scope, func(t *crmTx, brand *entities.Brand, conn usecase.CRMConnection) error {
		if brand.Status() != entities.BrandActive {
			return usecase.ErrConflict
		}
		if err := requireImportSnapshot(ctx, t, scope, conn); err != nil {
			return err
		}
		if _, err := t.tx.ExecContext(ctx, `DELETE FROM product_import_sessions WHERE brand_id=$1
            AND NOT file_import AND state NOT IN ('queued','running') AND expires_at<=clock_timestamp()`, scope.Brand); err != nil {
			return err
		}
		var limited bool
		if err := t.tx.GetContext(ctx, &limited, `SELECT
            count(*) FILTER (WHERE created_at>clock_timestamp()-INTERVAL '1 minute')>=12
            OR count(*) FILTER (WHERE state='preview')>=60
            FROM product_import_sessions WHERE brand_id=$1 AND NOT file_import`, scope.Brand); err != nil {
			return err
		}
		if limited {
			return usecase.ErrCRMRateLimited
		}
		plan, err := usecase.PlanImport(ctx, moyskladImportSource{tx: t, scope: scope, conn: conn}, after)
		if err != nil {
			return err
		}
		data, err := json.Marshal(plan)
		if err != nil {
			return err
		}
		if len(data) > 1024*1024 {
			return usecase.ErrCRMInvalidSnapshot
		}
		out.Preview = &plan
		out.Revision = importRevision(scope, 0, data, nil)
		var r struct {
			ID        int64
			ExpiresAt sql.NullTime `db:"expires_at"`
		}
		err = t.tx.GetContext(ctx, &r, `INSERT INTO product_import_sessions
            (brand_id,connection_id,snapshot_id,actor_id,config_generation,credential_generation,preview,revision,expires_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+INTERVAL '30 minutes')
            RETURNING id,expires_at`, scope.Brand, scope.Connection, scope.Snapshot, scope.Actor,
			conn.ConfigGeneration, conn.CredentialGeneration, string(data), out.Revision)
		out.ID, out.ExpiresAt = r.ID, r.ExpiresAt.Time
		return err
	})
	return
}

func (s *CRMImports) Session(ctx context.Context, scope usecase.ImportScope, id int64) (out usecase.ImportSession, err error) {
	err = s.withOwner(ctx, scope, func(t *crmTx, _ *entities.Brand, conn usecase.CRMConnection) error {
		r, err := loadImport(ctx, t, scope, id)
		if err != nil {
			return err
		}
		if r.State == "preview" {
			if err := r.verify(ctx, t, scope, conn); err != nil {
				return err
			}
		}
		out, err = r.view(ctx, t)
		return err
	})
	return
}

func (s *CRMImports) Select(ctx context.Context, scope usecase.ImportScope, id int64, revision string, choices []usecase.ImportChoice) (out usecase.ImportSession, err error) {
	err = s.withOwner(ctx, scope, func(t *crmTx, brand *entities.Brand, conn usecase.CRMConnection) error {
		r, err := loadImport(ctx, t, scope, id)
		if err != nil {
			return err
		}
		if r.State != "preview" || !brandCanImport(brand, scope.File) {
			return usecase.ErrConflict
		}
		if err := r.verify(ctx, t, scope, conn); err != nil {
			return err
		}
		out, err = r.view(ctx, t)
		if err != nil {
			return err
		}
		choices, err = usecase.CheckImportSelection(scope.Brand, *out.Preview, choices)
		if err != nil {
			return err
		}
		data, err := json.Marshal(choices)
		if err != nil {
			return err
		}
		out.Revision = importRevision(scope, id, r.Preview, data)
		if revision != r.Revision && out.Revision != r.Revision {
			return usecase.ErrConflict
		}
		out.Selection = choices
		_, err = t.tx.ExecContext(ctx, `UPDATE product_import_sessions SET selection=$3,revision=$4
            WHERE brand_id=$1 AND id=$2`, scope.Brand, id, string(data), out.Revision)
		return err
	})
	return
}

func (s *CRMImports) Confirm(ctx context.Context, scope usecase.ImportScope, id int64, revision string) (out usecase.ImportSession, err error) {
	err = s.withOwner(ctx, scope, func(t *crmTx, brand *entities.Brand, conn usecase.CRMConnection) error {
		r, err := loadImport(ctx, t, scope, id)
		if err != nil {
			return err
		}
		if r.Revision != revision {
			return usecase.ErrConflict
		}
		if r.State != "preview" {
			out, err = r.view(ctx, t)
			return err
		}
		if !brandCanImport(brand, scope.File) {
			return usecase.ErrConflict
		}
		if err := r.verify(ctx, t, scope, conn); err != nil {
			return err
		}
		view, err := r.view(ctx, t)
		if err != nil {
			return err
		}
		choices, err := usecase.CheckImportSelection(scope.Brand, *view.Preview, view.Selection)
		if err != nil {
			return err
		}
		data, err := json.Marshal(choices)
		if err != nil {
			return err
		}
		if importRevision(scope, id, r.Preview, data) != revision {
			return usecase.ErrConflict
		}
		// Expired jobs are terminalized by the worker. The unique active
		// session index enforces one queued/running job for the brand.
		_, err = t.tx.ExecContext(ctx, `UPDATE product_import_sessions SET state='queued',updated_at=clock_timestamp(),
            deadline_at=clock_timestamp()+INTERVAL '10 minutes',expires_at=clock_timestamp()+INTERVAL '7 days'
            WHERE brand_id=$1 AND id=$2`, scope.Brand, id)
		if err != nil {
			return err
		}
		for _, choice := range choices {
			_, err = t.tx.ExecContext(ctx, `INSERT INTO product_import_results (brand_id,session_id,item,name)
                VALUES ($1,$2,$3,$4)`, scope.Brand, id, choice.Item, view.Preview.Items[choice.Item].Product.Name)
			if err != nil {
				return err
			}
		}
		if scope.File {
			for index, item := range view.Preview.Items {
				state, code := "excluded", "not_selected"
				var id *int64
				switch item.State {
				case "imported":
					state, code, id = "imported", "already_imported", &item.Product.ExistingID
				case "error":
					state, code = "rejected", "invalid_item"
				}
				if _, err := t.tx.ExecContext(ctx, `INSERT INTO product_import_results
					(brand_id,session_id,item,name,state,code,product_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
					ON CONFLICT (brand_id,session_id,item) DO NOTHING`,
					scope.Brand, r.ID, index, item.Product.Name, state, code, id); err != nil {
					return err
				}
			}
		}
		if _, err := t.tx.ExecContext(ctx, `DELETE FROM product_import_sessions WHERE brand_id=$1 AND id IN (
            SELECT id FROM product_import_sessions WHERE brand_id=$1 AND file_import=$2 AND state IN ('completed','cancelled')
            ORDER BY updated_at DESC,id DESC OFFSET 199)`, scope.Brand, scope.File); err != nil {
			return err
		}
		r, err = loadImport(ctx, t, scope, id)
		if err != nil {
			return err
		}
		out, err = r.view(ctx, t)
		return err
	})
	return
}
