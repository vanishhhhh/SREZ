package postgresql

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/integration"
	"srez/internal/usecase"
)

type importWork struct {
	ID         int64
	Brand      int64 `db:"brand_id"`
	Connection int64 `db:"connection_id"`
	Snapshot   int64 `db:"snapshot_id"`
	Actor      int64 `db:"actor_id"`
}

func (s *CRMImports) Process(ctx context.Context, brands []int64) (bool, error) {
	return s.process(ctx, brands, false)
}

func (s *CRMImports) ProcessFile(ctx context.Context) (bool, error) {
	return s.process(ctx, nil, true)
}

func (s *CRMImports) process(ctx context.Context, brands []int64, file bool) (bool, error) {
	var work importWork
	err := s.crm.management.db.GetContext(ctx, &work, `SELECT id,brand_id,actor_id,
		COALESCE(connection_id,0) AS connection_id,COALESCE(snapshot_id,0) AS snapshot_id
        FROM product_import_sessions WHERE state IN ('queued','running') AND file_import=$2 AND ($2 OR brand_id=ANY($1))
        ORDER BY updated_at,id LIMIT 1`, pq.Array(brands), file)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	scope := usecase.ImportScope{Brand: work.Brand, Connection: work.Connection, Snapshot: work.Snapshot, Actor: work.Actor, File: file}
	err = s.crm.management.WithinBrand(ctx, scope.Brand, func(tx usecase.ManagementTx, brand *entities.Brand) error {
		t := &crmTx{managementTx: tx.(*managementTx), actor: scope.Actor}
		guard := requireCRMOwner(ctx, tx, scope.Actor)
		var conn usecase.CRMConnection
		if !scope.File && guard == nil && brand.Status() == entities.BrandActive {
			conn, guard = t.Connection(ctx, scope.Connection)
		}
		if guard != nil && !errors.Is(guard, usecase.ErrResourceHidden) && !errors.Is(guard, usecase.ErrForbidden) {
			return guard
		}
		var job struct {
			Config     int64 `db:"config_generation"`
			Credential int64 `db:"credential_generation"`
			Overdue    bool
		}
		err := t.tx.GetContext(ctx, &job, `SELECT COALESCE(config_generation,0) AS config_generation,
			COALESCE(credential_generation,0) AS credential_generation,
            deadline_at<=clock_timestamp() AS overdue FROM product_import_sessions
            WHERE `+importScopeSQL+` AND state IN ('queued','running') FOR UPDATE`,
			scope.Brand, scope.Connection, scope.Snapshot, scope.Actor, work.ID, scope.File)
		if errors.Is(err, sql.ErrNoRows) {
			// A different replica finished the session while this one waited.
			return nil
		}
		if err != nil {
			return err
		}
		switch {
		case job.Overdue:
			return cancelImport(ctx, t, work.ID, "deadline")
		case guard != nil || !brandCanImport(brand, scope.File):
			return cancelImport(ctx, t, work.ID, "access_changed")
		case scope.File:
			return processImportItem(ctx, t, work.ID, writeFileImportProduct)
		case conn.Provider != integration.MoySklad || conn.State != usecase.CRMActive ||
			conn.ConfigGeneration != job.Config || conn.CredentialGeneration != job.Credential:
			return cancelImport(ctx, t, work.ID, "snapshot_changed")
		}
		if err := requireImportSnapshot(ctx, t, scope, conn); errors.Is(err, usecase.ErrResourceHidden) {
			return cancelImport(ctx, t, work.ID, "snapshot_changed")
		} else if err != nil {
			return err
		}
		return processImportItem(ctx, t, work.ID, func(ctx context.Context, t *crmTx, plan usecase.ImportValidationResult, choice usecase.ImportChoice) (*int64, string, string, error) {
			return writeImportProduct(ctx, t, conn, plan, choice)
		})
	})
	return true, err
}

func cancelImport(ctx context.Context, t *crmTx, session int64, code string) error {
	if _, err := t.tx.ExecContext(ctx, `UPDATE product_import_results SET state='rejected',code=$3
        WHERE brand_id=$1 AND session_id=$2 AND state='queued'`, t.brandID, session, code); err != nil {
		return err
	}
	_, err := t.tx.ExecContext(ctx, `UPDATE product_import_sessions SET state='cancelled',updated_at=clock_timestamp()
        WHERE brand_id=$1 AND id=$2`, t.brandID, session)
	return err
}

type importProductWriter func(context.Context, *crmTx, usecase.ImportValidationResult, usecase.ImportChoice) (*int64, string, string, error)

func processImportItem(ctx context.Context, t *crmTx, session int64, write importProductWriter) error {
	var next struct {
		Item     int
		Attempts int
		Plan     json.RawMessage
		Choice   json.RawMessage
	}
	err := t.tx.GetContext(ctx, &next, `SELECT i.item,i.attempts,s.preview->'items'->i.item AS plan,choice.value AS choice
        FROM product_import_results i JOIN product_import_sessions s ON (s.brand_id,s.id)=(i.brand_id,i.session_id)
        CROSS JOIN LATERAL jsonb_array_elements(s.selection) AS choice(value)
        WHERE i.brand_id=$1 AND i.session_id=$2 AND i.state='queued' AND (choice.value->>'item')::int=i.item
        ORDER BY i.item LIMIT 1`, t.brandID, session)
	if errors.Is(err, sql.ErrNoRows) {
		// Lack of a corresponding selection indicates invalid persisted state.
		return cancelImport(ctx, t, session, "selection_changed")
	}
	if err != nil {
		return err
	}
	var plan usecase.ImportValidationResult
	var choice usecase.ImportChoice
	if json.Unmarshal(next.Plan, &plan) != nil || json.Unmarshal(next.Choice, &choice) != nil {
		return cancelImport(ctx, t, session, "selection_changed")
	}

	if _, err := t.tx.ExecContext(ctx, "SAVEPOINT import_product"); err != nil {
		return err
	}
	id, state, code, err := write(ctx, t, plan, choice)
	attempts := next.Attempts + 1
	if err != nil {
		if _, rollbackErr := t.tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT import_product"); rollbackErr != nil {
			return rollbackErr
		}
		id, state, code = nil, "rejected", "write_failed"
		if errors.Is(err, entities.ErrInvalidValue) {
			code = "invalid_item"
		} else if attempts < 3 {
			state, code = "queued", ""
		}
	}
	_, err = t.tx.ExecContext(ctx, `UPDATE product_import_results SET state=$4,code=$5,product_id=$6,attempts=$7
        WHERE brand_id=$1 AND session_id=$2 AND item=$3`, t.brandID, session, next.Item, state, code, id, attempts)
	if err != nil {
		return err
	}
	_, err = t.tx.ExecContext(ctx, `UPDATE product_import_sessions s SET updated_at=clock_timestamp(),
        state=CASE WHEN EXISTS (SELECT 1 FROM product_import_results i
            WHERE (i.brand_id,i.session_id)=(s.brand_id,s.id) AND i.state='queued')
            THEN 'running' ELSE 'completed' END WHERE s.brand_id=$1 AND s.id=$2`, t.brandID, session)
	return err
}

func writeImportProduct(ctx context.Context, t *crmTx, conn usecase.CRMConnection,
	plan usecase.ImportValidationResult, choice usecase.ImportChoice) (*int64, string, string, error) {
	product, err := usecase.ResolveImport(t.brandID, plan, choice, time.Now().UTC())
	if err != nil {
		return nil, "", "", err
	}
	parent := plan.Product.ID
	variantIDs := make([]string, 0, len(plan.Product.Variants))
	for _, v := range plan.Product.Variants {
		if !v.Archived {
			variantIDs = append(variantIDs, v.ID)
		}
	}
	var existing struct {
		Parent  *int64
		Variant bool
	}
	err = t.tx.GetContext(ctx, &existing, `SELECT max(product_id) FILTER (WHERE kind='product') AS parent,
        count(*) FILTER (WHERE kind<>'product')>0 AS variant
        FROM crm_external_ids WHERE (brand_id,provider,external_account_id)=($1,$2,$3)
        AND ((kind IN ('product','standalone') AND external_id=$4) OR
            (kind='variant' AND external_id=ANY($5)))`, t.brandID, conn.Provider, conn.Account, parent, pq.Array(variantIDs))
	if err != nil {
		return nil, "", "", err
	}
	if existing.Parent != nil {
		return existing.Parent, "imported", "already_imported", nil
	}
	if existing.Variant {
		return nil, "rejected", "mapped_variant", nil
	}
	id, variants, err := insertImportedDraft(ctx, t.managementTx, *product, plan.Product.Variants)
	if err != nil {
		return nil, "", "", err
	}
	if err = insertImportMapping(ctx, t, conn, "product", parent, id, nil, nil); err != nil {
		return nil, "", "", err
	}
	for _, v := range variants {
		if err := insertImportMapping(ctx, t, conn, "variant", v.ExternalID, id, &v.ColorID, &v.VariantID); err != nil {
			return nil, "", "", err
		}
	}
	return &id, "created", "", nil
}

func insertImportMapping(ctx context.Context, t *crmTx, conn usecase.CRMConnection,
	kind, externalID string, product int64, color, variant *int64) error {
	_, err := t.tx.ExecContext(ctx, `INSERT INTO crm_external_ids
        (brand_id,connection_id,provider,external_account_id,kind,external_id,product_id,color_id,variant_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, t.brandID, conn.ID, conn.Provider, conn.Account, kind, externalID,
		product, color, variant)
	return err
}
