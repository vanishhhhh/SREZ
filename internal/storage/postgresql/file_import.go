package postgresql

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/fileimport"
	"srez/internal/usecase"
)

func (s *CRMImports) FileAccess(ctx context.Context, scope usecase.ImportScope, upload bool) error {
	return s.withOwner(ctx, scope, func(t *crmTx, brand *entities.Brand, _ usecase.CRMConnection) error {
		if !brandCanImport(brand, true) {
			return usecase.ErrConflict
		}
		if !upload {
			return nil
		}
		result, err := t.tx.ExecContext(ctx, `INSERT INTO product_import_upload_limits(brand_id,window_started_at,uploads)
			VALUES ($1,statement_timestamp(),1) ON CONFLICT (brand_id) DO UPDATE SET
			window_started_at=CASE WHEN product_import_upload_limits.window_started_at <= statement_timestamp()-INTERVAL '1 minute'
				THEN statement_timestamp() ELSE product_import_upload_limits.window_started_at END,
			uploads=CASE WHEN product_import_upload_limits.window_started_at <= statement_timestamp()-INTERVAL '1 minute'
				THEN 1 ELSE product_import_upload_limits.uploads+1 END
			WHERE product_import_upload_limits.uploads < 20
				OR product_import_upload_limits.window_started_at <= statement_timestamp()-INTERVAL '1 minute'`, scope.Brand)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err == nil && count == 0 {
			return usecase.ErrCRMRateLimited
		}
		return err
	})
}

func (s *CRMImports) FilePreview(ctx context.Context, scope usecase.ImportScope, source usecase.ImportSource) (usecase.FileImportPreview, error) {
	out := usecase.FileImportPreview{Batches: []int64{}}
	err := s.withOwner(ctx, scope, func(t *crmTx, brand *entities.Brand, _ usecase.CRMConnection) error {
		if !brandCanImport(brand, true) {
			return usecase.ErrConflict
		}
		if _, err := t.tx.ExecContext(ctx, `DELETE FROM product_import_sessions WHERE brand_id=$1
			AND file_import AND state NOT IN ('queued','running') AND expires_at<=clock_timestamp()`, scope.Brand); err != nil {
			return err
		}
		var previews int
		if err := t.tx.GetContext(ctx, &previews, `SELECT count(*) FROM product_import_sessions
			WHERE brand_id=$1 AND file_import AND state='preview'`, scope.Brand); err != nil {
			return err
		}

		after := ""
		for {
			if len(out.Batches)+previews >= 75 {
				return usecase.ErrCRMRateLimited
			}
			plan, err := usecase.PlanImport(ctx, seenFileSource{source: source, tx: t}, after)
			if err != nil {
				return err
			}
			if len(plan.Items) == 0 || out.Products+len(plan.Items) > fileimport.MaxProducts {
				return fileimport.ErrLimit
			}
			body, err := json.Marshal(plan)
			if err != nil {
				return err
			}
			if len(body) > 1024*1024 {
				return fileimport.ErrLimit
			}
			var id int64
			err = t.tx.GetContext(ctx, &id, `INSERT INTO product_import_sessions
				(brand_id,actor_id,file_import,preview,revision,expires_at)
				VALUES ($1,$2,true,$3,$4,clock_timestamp()+INTERVAL '30 minutes') RETURNING id`,
				scope.Brand, scope.Actor, string(body), importRevision(scope, 0, body, nil))
			if err != nil {
				return err
			}
			out.Batches = append(out.Batches, id)
			out.Products += len(plan.Items)
			for _, item := range plan.Items {
				out.Variants += len(item.Product.Variants)
				switch item.State {
				case "ready":
					out.Ready++
				case "warning":
					out.Warnings++
				case "error":
					out.Errors++
				case "imported":
					out.Imported++
				}
			}
			after = plan.Next
			if after == "" {
				return nil
			}
		}
	})
	if err != nil {
		return usecase.FileImportPreview{}, err
	}
	return out, nil
}

type seenFileSource struct {
	source usecase.ImportSource
	tx     *crmTx
}

func (s seenFileSource) Products(ctx context.Context, after string) ([]usecase.ImportProduct, string, error) {
	items, next, err := s.source.Products(ctx, after)
	if err != nil {
		return nil, "", err
	}
	keys := []string{}
	for _, item := range items {
		keys = append(keys, item.FileKeys...)
	}
	var mappings []struct {
		Key string `db:"source_key"`
		ID  int64  `db:"product_id"`
	}
	err = s.tx.tx.SelectContext(ctx, &mappings, `SELECT source_key,product_id FROM product_import_file_keys
		WHERE brand_id=$1 AND source_key=ANY($2)`, s.tx.brandID, pq.Array(keys))
	if err != nil {
		return nil, "", err
	}
	seen := map[string]int64{}
	for _, mapped := range mappings {
		seen[mapped.Key] = mapped.ID
	}
	for i := range items {
		for _, key := range items[i].FileKeys {
			if id := seen[key]; id != 0 {
				items[i].ExistingID = id
				break
			}
		}
	}
	return items, next, nil
}

func writeFileImportProduct(ctx context.Context, t *crmTx, plan usecase.ImportValidationResult, choice usecase.ImportChoice) (*int64, string, string, error) {
	p, err := usecase.ResolveImport(t.brandID, plan, choice, time.Now().UTC())
	if err != nil || len(plan.Product.FileKeys) == 0 {
		return nil, "", "", entities.ErrInvalidValue
	}
	var prior int64
	err = t.tx.GetContext(ctx, &prior, `SELECT product_id FROM product_import_file_keys
		WHERE brand_id=$1 AND source_key=ANY($2) ORDER BY source_key LIMIT 1`,
		t.brandID, pq.Array(plan.Product.FileKeys))
	if err == nil {
		return &prior, "imported", "already_imported", nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, "", "", err
	}
	id, _, err := insertImportedDraft(ctx, t.managementTx, *p, plan.Product.Variants)
	if err != nil {
		return nil, "", "", err
	}
	_, err = t.tx.ExecContext(ctx, `INSERT INTO product_import_file_keys (brand_id,source_key,product_id)
		SELECT $1,source_key,$3 FROM unnest($2::text[]) AS keys(source_key)`, t.brandID, pq.Array(plan.Product.FileKeys), id)
	return &id, "created", "", err
}

func (s *CRMImports) CleanupFileImports(ctx context.Context) error {
	_, err := s.crm.management.db.ExecContext(ctx, `DELETE FROM product_import_sessions i USING (
		SELECT brand_id,id FROM product_import_sessions WHERE file_import AND state NOT IN ('queued','running')
			AND expires_at <= clock_timestamp() ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
		) old WHERE (i.brand_id,i.id)=(old.brand_id,old.id)`)
	return err
}

func (s *CRMImports) FileReport(ctx context.Context, scope usecase.ImportScope, ids []int64) (usecase.ImportJob, error) {
	var report usecase.ImportJob
	err := s.withOwner(ctx, scope, func(t *crmTx, _ *entities.Brand, _ usecase.CRMConnection) error {
		for _, id := range ids {
			r, err := loadImport(ctx, t, scope, id)
			if err != nil {
				return err
			}
			if r.State == "queued" || r.State == "running" {
				return usecase.ErrConflict
			}
			session, err := r.view(ctx, t)
			if err != nil {
				return err
			}
			if session.Job != nil {
				report.Results = append(report.Results, session.Job.Results...)
				continue
			}
			for index, item := range session.Preview.Items {
				result := usecase.ImportResult{Item: index, Name: item.Product.Name, SourceRow: item.Product.SourceRow, State: "excluded", Code: "not_confirmed"}
				if item.State == "imported" {
					result.State, result.Code, result.ProductID = "imported", "already_imported", &item.Product.ExistingID
				}
				if item.State == "error" {
					result.State, result.Code = "rejected", "invalid_item"
				}
				report.Results = append(report.Results, result)
			}
		}
		return nil
	})
	return report, err
}
