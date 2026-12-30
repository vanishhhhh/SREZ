package usecase

import (
	"context"
	"errors"

	"srez/internal/entities"
)

var ErrBrandPageSurfaceRequired = errors.New("brand page surface required")

var ErrBrandPageWritesLimited = errors.New("brand page version is read-only during rollout")

// EnableCustomSectionWrites is an independent reader-first rollout gate.
func (m *Management) EnableCustomSectionWrites() { m.customSectionWrites = true }

func (m *Management) EnableVideoWrites() { m.videoWrites = true }
func (m *Management) EnableLookWrites()  { m.lookWrites = true }

// EnableCollectionWrites opts in at startup after all readers support the block.
func (m *Management) EnableCollectionWrites() { m.collectionWritesEnabled = true }

// LimitBrandPageWrites is applied once at startup, before routes are served.
// Read support remains independent of the write gate.
func (m *Management) LimitBrandPageWrites(version int) error {
	if version < entities.BrandPageVersion || version > entities.BrandPageGlobalStyleVersion {
		return entities.ErrInvalidValue
	}
	m.brandPageWriteVersion = version
	return nil
}

func (m *Management) EditBrandPage(ctx context.Context, uid, id int64) (entities.BrandPageEditorState, error) {
	return m.brandPage(ctx, uid, id, studioEdit, nil)
}

func (m *Management) SaveBrandPage(ctx context.Context, uid, id, revision int64, draft entities.BrandPageConfig) (entities.BrandPageEditorState, error) {
	return m.SaveBrandPageWithCapabilities(ctx, uid, id, revision, draft, false)
}

func (m *Management) SaveBrandPageWithCapabilities(ctx context.Context, uid, id, revision int64, draft entities.BrandPageConfig, localSurfaceWrites bool) (entities.BrandPageEditorState, error) {
	if err := draft.Validate(); err != nil {
		return entities.BrandPageEditorState{}, err
	}
	return m.updateBrandPage(ctx, uid, id, revision, studioEdit, func(page *entities.BrandPageEditorState) error {
		if draft.SchemaVersion > m.brandPageWriteVersion || page.Draft.SchemaVersion > m.brandPageWriteVersion {
			return ErrBrandPageWritesLimited
		}
		if page.Draft.SchemaVersion >= entities.BrandPageVisualIdentityVersion && draft.SchemaVersion < page.Draft.SchemaVersion {
			return ErrConflict
		}
		// A client that predates separate layouts must not erase a retained structure.
		if page.Draft.PhoneLayout != nil && draft.PhoneLayout == nil {
			return ErrConflict
		}
		if !localSurfaceWrites && page.Draft.HasLocalSurfaces() {
			return ErrBrandPageSurfaceRequired
		}
		// Old editors omit the field. Only an explicit standard selection can clear glass.
		if page.Draft.Surface == "liquid-glass" && draft.Surface == "" {
			return ErrBrandPageSurfaceRequired
		}
		page.Draft = draft
		return nil
	})
}

func (m *Management) PublishBrandPage(ctx context.Context, uid, id, revision int64) (entities.BrandPageEditorState, error) {
	return m.updateBrandPage(ctx, uid, id, revision, studioPublish, func(page *entities.BrandPageEditorState) error {
		if revision == 0 {
			return ErrConflict
		}
		if err := page.Draft.ValidatePublish(); err != nil {
			return err
		}
		if page.Draft.SchemaVersion > m.brandPageWriteVersion {
			return ErrBrandPageWritesLimited
		}
		publishedRevision := page.Revision
		page.PublishedRevision = &publishedRevision
		snapshot := page.Draft
		page.Published = &snapshot
		return nil
	})
}

func (m *Management) updateBrandPage(ctx context.Context, uid, id, revision int64, permission BrandPermission, change func(*entities.BrandPageEditorState) error) (entities.BrandPageEditorState, error) {
	return m.brandPage(ctx, uid, id, permission, func(page *entities.BrandPageEditorState) error {
		if page.Revision != revision || revision >= entities.MaxBrandPageRevision {
			return ErrConflict
		}
		page.Revision++
		return change(page)
	})
}

func (m *Management) brandPage(ctx context.Context, uid, id int64, permission BrandPermission, change func(*entities.BrandPageEditorState) error) (entities.BrandPageEditorState, error) {
	var page entities.BrandPageEditorState
	err := m.brand(ctx, uid, id, permission, func(tx ManagementTx, brand *entities.Brand) error {
		if brand.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		saved, err := tx.BrandPage(ctx)
		if err != nil {
			return err
		}
		if saved == nil {
			page.Draft = entities.DefaultBrandPage(brand.Appearance())
		} else {
			page = *saved
		}
		if change != nil {
			previous := page.Draft
			if err := change(&page); err != nil {
				return err
			}
			// Check both draft writes and publication under the existing brand lock.
			for _, block := range page.Draft.Blocks {
				if block.Type == entities.BrandPageCollection && !m.collectionWritesEnabled {
					return ErrBrandPageWritesLimited
				}
				if video := block.Video; video != nil {
					if !m.videoWrites {
						return ErrBrandPageWritesLimited
					}
					if permission == studioPublish && (video.Clip == nil || video.Cover == nil) {
						return entities.ErrInvalidValue
					}
				}
				ids := block.Content.ProductIDs
				requirePublished := true
				if look := block.Look; look != nil {
					if !m.lookWrites {
						return ErrBrandPageWritesLimited
					}
					if permission == studioPublish && (look.Photo == nil || len(look.Pins) == 0) {
						return entities.ErrInvalidValue
					}
					ids = look.ProductIDs()
				}
				if block.Custom != nil {
					if !m.customSectionWrites {
						return ErrBrandPageWritesLimited
					}
					// Columns retain cards for later editing but render only the slots.
					requirePublished = block.Custom.Layout != "Три колонки"
					for _, part := range block.Custom.Parts {
						if part.ProductID != nil {
							ids = append(ids, *part.ProductID)
						}
					}
				}
				for i, productID := range ids {
					product, err := tx.Product(ctx, productID)
					if err != nil {
						return err
					}
					if product == nil || product.BrandID() != id || (requirePublished && brand.Status() != entities.BrandActive) {
						return entities.ErrInvalidValue
					}
					if requirePublished && product.Status() != entities.ProductPublished {
						// Only the stored draft can authorize retaining a stale pin.
						if permission == studioEdit && block.Look != nil && savedLookPin(previous, block.ID, block.Look.Pins[i]) {
							continue
						}
						return entities.ErrInvalidValue
					}
				}
			}
			if err := tx.SaveBrandPage(ctx, page); err != nil {
				return err
			}
		}
		page.CustomSectionWrites = m.customSectionWrites
		page.VideoWrites = m.videoWrites
		page.LookWrites = m.lookWrites
		page.CollectionWritesEnabled = m.collectionWritesEnabled
		page.MaxWriteVersion = m.brandPageWriteVersion
		page.MediaIDs, err = tx.BrandEditorialMedia(ctx)
		return err
	})
	return page, err
}

// Both snapshots have validated coordinates. Pin order can change when a sibling is removed.
func savedLookPin(previous entities.BrandPageConfig, blockID string, pin entities.LookPin) bool {
	for _, block := range previous.Blocks {
		if block.ID != blockID || block.Look == nil {
			continue
		}
		for _, old := range block.Look.Pins {
			if old.ProductID == pin.ProductID {
				return *old.X == *pin.X && *old.Y == *pin.Y
			}
		}
	}
	return false
}
