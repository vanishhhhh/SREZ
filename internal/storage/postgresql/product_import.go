package postgresql

import (
	"context"
	"strings"

	"srez/internal/entities"
	"srez/internal/usecase"
)

type importVariantBinding struct {
	ExternalID string
	ColorID    int64
	VariantID  int64
}

// insertImportedDraft writes the catalog part of an import within the caller's
// transaction. Source identity bindings and the job result are persisted by the
// caller before that transaction commits.
func insertImportedDraft(ctx context.Context, tx *managementTx, product entities.Product,
	variants []usecase.ImportVariant) (int64, []importVariantBinding, error) {
	saved, err := insertDraftProduct(ctx, tx.tx, product)
	if err != nil {
		return 0, nil, err
	}
	colors := make(map[string]int64)
	bindings := make([]importVariantBinding, 0, len(variants))
	for _, v := range variants {
		if v.Archived {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(v.Color))
		colorID, ok := colors[key]
		if !ok {
			color, err := entities.NewProductColor(saved.ID(), v.Color, nil)
			if err != nil {
				return 0, nil, err
			}
			inserted, err := tx.InsertColor(ctx, *color)
			if err != nil {
				return 0, nil, err
			}
			colorID = inserted.ID()
			colors[key] = colorID
		}
		variant, err := entities.NewProductVariant(colorID, v.Size, 0, v.SKU)
		if err != nil {
			return 0, nil, err
		}
		inserted, err := tx.InsertVariant(ctx, *variant)
		if err != nil {
			return 0, nil, err
		}
		bindings = append(bindings, importVariantBinding{ExternalID: v.ID, ColorID: colorID, VariantID: inserted.ID()})
	}
	return saved.ID(), bindings, nil
}
