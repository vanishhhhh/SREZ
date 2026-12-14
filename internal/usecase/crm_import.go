package usecase

import (
	"context"
	"encoding/hex"
	"strings"
	"time"

	"srez/internal/entities"
)

type ImportScope struct {
	Brand, Connection, Snapshot, Actor int64
	File                               bool
}

type CRMImportStore interface {
	Preview(context.Context, ImportScope, string) (ImportSession, error)
	Session(context.Context, ImportScope, int64) (ImportSession, error)
	Select(context.Context, ImportScope, int64, string, []ImportChoice) (ImportSession, error)
	Confirm(context.Context, ImportScope, int64, string) (ImportSession, error)
	Process(context.Context, []int64) (bool, error)
}

func (s *CRM) ConfigureImport(store CRMImportStore) { s.imports = store }

func (s *CRM) importAccess(scope ImportScope) error {
	if _, ok := s.brands[scope.Brand]; !ok || s.imports == nil {
		return ErrResourceHidden
	}
	return nil
}

func (s *CRM) ImportPreview(ctx context.Context, scope ImportScope, after string) (ImportSession, error) {
	if err := s.importAccess(scope); err != nil {
		return ImportSession{}, err
	}
	if len(after) > 255 || !validImportText(after) || strings.ContainsAny(after, "\r\n\t") {
		return ImportSession{}, entities.ErrInvalidValue
	}
	return s.imports.Preview(ctx, scope, after)
}

func (s *CRM) ImportSession(ctx context.Context, scope ImportScope, id int64) (ImportSession, error) {
	if err := s.importAccess(scope); err != nil {
		return ImportSession{}, err
	}
	return s.imports.Session(ctx, scope, id)
}

func (s *CRM) SelectImport(ctx context.Context, scope ImportScope, id int64, revision string, choices []ImportChoice) (ImportSession, error) {
	if err := s.importAccess(scope); err != nil {
		return ImportSession{}, err
	}
	if !ValidImportRevision(revision) {
		return ImportSession{}, entities.ErrInvalidValue
	}
	return s.imports.Select(ctx, scope, id, revision, choices)
}

func (s *CRM) ConfirmImport(ctx context.Context, scope ImportScope, id int64, revision string) (ImportSession, error) {
	if err := s.importAccess(scope); err != nil {
		return ImportSession{}, err
	}
	if !s.WorkerEnabled() {
		if _, err := s.imports.Session(ctx, scope, id); err != nil {
			return ImportSession{}, err
		}
		return ImportSession{}, ErrCRMWorkerDisabled
	}
	if !ValidImportRevision(revision) {
		return ImportSession{}, entities.ErrInvalidValue
	}
	return s.imports.Confirm(ctx, scope, id, revision)
}

func ValidImportRevision(revision string) bool {
	_, err := hex.DecodeString(revision)
	return len(revision) == 64 && err == nil
}

func (s *CRM) RunImportWorker(ctx context.Context, report func()) {
	if !s.WorkerEnabled() || s.imports == nil {
		return
	}
	brands := make([]int64, 0, len(s.brands))
	for id := range s.brands {
		brands = append(brands, id)
	}
	RunProductImportWorker(ctx, func(ctx context.Context) (bool, error) {
		return s.imports.Process(ctx, brands)
	}, report)
}

func RunProductImportWorker(ctx context.Context, process func(context.Context) (bool, error), report func()) {
	for ctx.Err() == nil {
		dbCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		processed, err := process(dbCtx)
		cancel()
		if err == nil && processed {
			continue
		}
		if err != nil && ctx.Err() == nil && report != nil {
			report()
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-ctx.Done():
		case <-timer.C:
		}
		timer.Stop()
	}
}
