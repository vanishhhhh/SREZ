package postgresql_test

import (
	"context"
	"errors"
	"sync"
	"testing"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresBrandPageRevisionAndMembership(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	ctx := context.Background()
	users := usecase.NewUsers(postgresql.NewUsers(db))
	owner := managedUser(t, users, "page_owner")
	editor := managedUser(t, users, "page_editor")
	other := managedUser(t, users, "page_other")
	service := usecase.NewManagement(postgresql.NewManagement(db))
	brand, err := service.CreateBrand(ctx, owner, "Editorial brand", "page-brand")
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := service.CreateBrand(ctx, other, "Foreign brand", "page-foreign")
	if err != nil {
		t.Fatal(err)
	}
	id := brand.ID()
	if _, err = service.EditBrandPage(ctx, owner, foreign.ID()); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatalf("cross-brand read: %v", err)
	}
	if _, err = service.Invite(ctx, owner, id, "page_editor"); err != nil {
		t.Fatal(err)
	}
	if _, err = service.Invitation(ctx, editor, id, true); err != nil {
		t.Fatal(err)
	}
	initial, err := service.EditBrandPage(ctx, owner, id)
	if err != nil || initial.Revision != 0 || initial.Published != nil {
		t.Fatal(initial, err)
	}
	if _, err = service.PublishBrandPage(ctx, editor, id, 0); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatalf("editor publication: %v", err)
	}
	if _, err = service.PublishBrandPage(ctx, other, id, 0); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatalf("outsider publish: %v", err)
	}
	if err = service.Revoke(ctx, owner, id, editor); err != nil {
		t.Fatal(err)
	}
	if _, err = service.EditBrandPage(ctx, editor, id); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatalf("revoked read: %v", err)
	}
	var writers sync.WaitGroup
	results := make(chan error, 2)
	for _, color := range []string{"#121212", "#ababab"} {
		writers.Go(func() {
			config := entities.DefaultBrandPage(entities.BrandAppearance{AccentColor: color})
			_, err := service.SaveBrandPage(ctx, owner, id, 0, config)
			results <- err
		})
	}
	writers.Wait()
	close(results)
	success, conflicts := 0, 0
	for err := range results {
		switch {
		case err == nil:
			success++
		case errors.Is(err, usecase.ErrConflict):
			conflicts++
		default:
			t.Fatal(err)
		}
	}
	if success != 1 || conflicts != 1 {
		t.Fatal(success, conflicts)
	}
	saved, err := service.EditBrandPage(ctx, owner, id)
	if err != nil || saved.Revision != 1 || saved.Draft.Appearance.AccentColor == "" || saved.Published != nil {
		t.Fatal(saved, err)
	}
	published, err := service.PublishBrandPage(ctx, owner, id, saved.Revision)
	if err != nil || published.Revision != 2 || published.PublishedRevision == nil || *published.PublishedRevision != 2 || published.Published == nil {
		t.Fatal(published, err)
	}
	if b, err := postgresql.NewBrands(db).GetActiveBySlug(ctx, "page-brand"); err != nil || b != nil {
		t.Fatal("published layout must not publish the brand", b, err)
	}
	for _, version := range []int{2, 3} {
		candidate := entities.DefaultBrandPage(entities.BrandAppearance{})
		candidate.SchemaVersion = version
		draft, err := service.SaveBrandPage(ctx, owner, id, published.Revision, candidate)
		if err != nil {
			t.Fatal(err)
		}
		published, err = service.PublishBrandPage(ctx, owner, id, draft.Revision)
		if err != nil || published.Published.SchemaVersion != version {
			t.Fatal(err)
		}
	}
	reader := usecase.NewManagement(postgresql.NewManagement(db))
	if err = reader.LimitBrandPageWrites(2); err != nil {
		t.Fatal(err)
	}
	if read, err := reader.EditBrandPage(ctx, owner, id); err != nil || read.Published.SchemaVersion != 3 {
		t.Fatal(err)
	}
	if _, err = reader.SaveBrandPage(ctx, owner, id, published.Revision, published.Draft); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatal(err)
	}
	if _, err = reader.PublishBrandPage(ctx, owner, id, published.Revision); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatal(err)
	}
	if _, err = db.Exec(`UPDATE brands SET status='suspended' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err = service.EditBrandPage(ctx, owner, id); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal(err)
	}
}

func TestPostgresBrandPageV5RolloutAndRevision(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := t.Context()
	editor := managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), "style_editor")
	_, err := f.m.Invite(ctx, f.owner, f.brand, "style_editor")
	pvmCheck(t, err)
	_, err = f.m.Invitation(ctx, editor, f.brand, true)
	pvmCheck(t, err)
	pvmCheck(t, f.m.LimitBrandPageWrites(4))
	legacy := entities.DefaultBrandPage(entities.BrandAppearance{BackgroundColor: "#f6f5f1"})
	legacy.SchemaVersion = 4
	legacy.Blocks[0].Layout = "typographic"
	legacy.Blocks[0].Content.Source = "campaign"
	legacy.Blocks[0].Campaign = &entities.BrandPageCampaign{Heading: "brand"}
	legacy.Blocks[1].Composition = &entities.BrandComposition{Spacing: "compact"}
	draft, err := f.m.SaveBrandPage(ctx, f.owner, f.brand, 0, legacy)
	pvmCheck(t, err)
	live, err := f.m.PublishBrandPage(ctx, f.owner, f.brand, draft.Revision)
	pvmCheck(t, err)

	next := legacy
	next.Blocks = append([]entities.BrandPageBlock(nil), legacy.Blocks...)
	next.SchemaVersion = 5
	if _, err := f.m.SaveBrandPage(ctx, editor, f.brand, live.Revision, next); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatal("V4 writer accepted V5", err)
	}
	pvmCheck(t, f.m.LimitBrandPageWrites(5))
	draft, err = f.m.SaveBrandPage(ctx, editor, f.brand, live.Revision, next)
	pvmCheck(t, err)
	if draft.Draft.SchemaVersion != 5 || draft.Published.SchemaVersion != 4 ||
		*draft.PublishedRevision != *live.PublishedRevision || draft.Draft.Blocks[1].Composition.Spacing != "compact" {
		t.Fatal("conversion changed live or existing block settings")
	}
	if _, err := f.m.PublishBrandPage(ctx, editor, f.brand, draft.Revision); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("editor published V5", err)
	}
	if _, err := f.m.SaveBrandPage(ctx, f.owner, f.brand, live.Revision, next); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal("stale revision accepted", err)
	}

	next.Blocks[0].Campaign = &entities.BrandPageCampaign{
		Heading:   "brand",
		Direction: &entities.BrandHeroDirection{CTA: "Каталог", Mobile: &entities.BrandHeroTreatment{Size: "small"}},
	}
	next.Logo = &entities.BrandLogoIdentity{Mode: "text", Text: &entities.BrandLogoText{Value: "Проба Atelier"}, Frame: &entities.BrandLogoStyle{Shape: "wide"}}
	next.Style = &entities.BrandGlobalStyle{Spacing: "spacious", Button: "filled"}
	next.Blocks[2].Style = &entities.BrandBlockStyle{Button: "outline", Mobile: &entities.BrandGlobalStyle{Spacing: "default", Button: "soft"}}
	draft, err = f.m.SaveBrandPage(ctx, editor, f.brand, draft.Revision, next)
	pvmCheck(t, err)
	live, err = f.m.PublishBrandPage(ctx, f.owner, f.brand, draft.Revision)
	pvmCheck(t, err)
	pvmCheck(t, f.m.LimitBrandPageWrites(4))
	read, err := f.m.EditBrandPage(ctx, f.owner, f.brand)
	pvmCheck(t, err)
	if read.MaxWriteVersion != 4 || read.Published.SchemaVersion != 5 ||
		read.Published.Blocks[0].Campaign.Direction.CTA != "Каталог" || read.Published.Logo == nil || read.Published.Logo.Text.Value != "Проба Atelier" || read.Published.Style.Spacing != "spacious" || read.Published.Blocks[2].Style.Mobile.Button != "soft" {
		t.Fatal("V5 compatible reader lost published values")
	}
	if _, err := f.m.PublishBrandPage(ctx, f.owner, f.brand, live.Revision); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatal("publish bypassed write limit", err)
	}
	pvmCheck(t, f.m.LimitBrandPageWrites(5))
	if _, err := f.m.SaveBrandPage(ctx, editor, f.brand, live.Revision, legacy); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal("downgrade allowed", err)
	}
	pvmCheck(t, f.m.ChangeStaffGrants(ctx, f.owner, f.brand, editor, []string{"support"}))
	if _, err := f.m.EditBrandPage(ctx, editor, f.brand); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("support-only member read V5 draft", err)
	}
	if _, err := f.m.SaveBrandPage(ctx, editor, f.brand, live.Revision, next); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("support-only member saved V5 draft", err)
	}
	if _, err := f.m.PublishBrandPage(ctx, editor, f.brand, live.Revision); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("support-only member published V5 draft", err)
	}
}

func TestBrandPageCollectionRollout(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := context.Background()
	ordinary := entities.DefaultBrandPage(entities.BrandAppearance{})
	ordinary.SchemaVersion = entities.BrandPageEditorialVersion
	saved, err := f.m.SaveBrandPage(ctx, f.owner, f.brand, 0, ordinary)
	pvmCheck(t, err)
	published, err := f.m.PublishBrandPage(ctx, f.owner, f.brand, saved.Revision)
	pvmCheck(t, err)
	if published.CollectionWritesEnabled || published.MaxWriteVersion != 3 {
		t.Fatal("unexpected defaults")
	}
	draft := ordinary
	draft.Blocks = append(draft.Blocks, entities.BrandPageBlock{ID: "selection", Type: entities.BrandPageCollection, Layout: "grid", Content: entities.BrandPageContent{Source: "brand_selection", ProductIDs: []int64{f.product}}})
	if _, err = f.m.SaveBrandPage(ctx, f.owner, f.brand, published.Revision, draft); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatalf("disabled save: %v", err)
	}
	writer := usecase.NewManagement(postgresql.NewManagement(f.db))
	writer.EnableCollectionWrites()
	saved, err = writer.SaveBrandPage(ctx, f.owner, f.brand, published.Revision, draft)
	pvmCheck(t, err)
	if !saved.CollectionWritesEnabled {
		t.Fatal("missing capability")
	}
	if _, err = f.m.PublishBrandPage(ctx, f.owner, f.brand, saved.Revision); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatalf("disabled publish: %v", err)
	}
	published, err = writer.PublishBrandPage(ctx, f.owner, f.brand, saved.Revision)
	pvmCheck(t, err)
	read, err := f.m.EditBrandPage(ctx, f.owner, f.brand)
	pvmCheck(t, err)
	if read.CollectionWritesEnabled || read.Revision != published.Revision || read.Published == nil || read.Published.Blocks[4].Content.ProductIDs[0] != f.product || read.Draft.Blocks[4].Type != entities.BrandPageCollection {
		t.Fatal("collection read failed with writes disabled")
	}
}

func TestBrandPageInactiveProduct(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := context.Background()
	f.m.EnableCustomSectionWrites()
	section := &entities.CustomSection{Layout: "70/30", PhoneOrder: "123", Align: "Слева", Space: "Обычные", Surface: "Песок", Mobile: "Фото первым", Slots: []entities.SectionSlot{{ID: 1}, {ID: 2}, {ID: 3}}, Parts: []entities.SectionPart{{ID: 1, Kind: "product", ProductID: &f.product}}}
	draft := entities.DefaultBrandPage(entities.BrandAppearance{})
	draft.SchemaVersion = 2
	draft.Blocks = append(draft.Blocks, entities.BrandPageBlock{ID: "custom", Type: entities.BrandPageCustom, Layout: "section", Content: entities.BrandPageContent{Source: "custom"}, Custom: section})
	var rev int64
	save := func(want error) {
		t.Helper()
		state, err := f.m.SaveBrandPage(ctx, f.owner, f.brand, rev, draft)
		if !errors.Is(err, want) {
			t.Fatalf("save %s: got %v, want %v", section.Layout, err, want)
		}
		if err == nil {
			rev = state.Revision
		}
	}
	save(nil)
	section.Layout = "Три колонки"
	_, err := f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "unpublish")
	pvmCheck(t, err)
	if _, err = f.m.PublishBrandPage(ctx, f.owner, f.brand, rev); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatalf("published unavailable active card: %v", err)
	}
	save(nil)
	published, err := f.m.PublishBrandPage(ctx, f.owner, f.brand, rev)
	pvmCheck(t, err)
	rev = published.Revision
	state, err := f.m.EditBrandPage(ctx, f.owner, f.brand)
	pvmCheck(t, err)
	for _, page := range []*entities.BrandPageConfig{&state.Draft, state.Published} {
		if *page.Blocks[4].Custom.Parts[0].ProductID != f.product {
			t.Fatal("lost inactive product")
		}
	}
	unknown := f.product + 1000
	section.Parts[0].ProductID = &unknown
	save(entities.ErrInvalidValue)
	section.Parts[0].ProductID = &f.product
	section.Layout = "70/30"
	save(entities.ErrInvalidValue)
	section.Parts = []entities.SectionPart{}
	save(nil)
}

func TestBrandPageLookRollout(t *testing.T) {
	f := newPVMFixture(t, true)
	ctx := context.Background()
	draft := entities.DefaultBrandPage(entities.BrandAppearance{})
	draft.SchemaVersion = 2
	center := 0.5
	pin := entities.LookPin{ProductID: f.product, X: &center, Y: &center}
	look := &entities.BrandLook{Ratio: "4:5", Align: "center", Pins: []entities.LookPin{pin}}
	draft.Blocks = append(draft.Blocks, entities.BrandPageBlock{ID: "look", Type: entities.BrandPageLook, Layout: "look", Content: entities.BrandPageContent{Source: "look"}, Look: look})
	if _, err := f.m.SaveBrandPage(ctx, f.owner, f.brand, 0, draft); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatalf("default gate: %v", err)
	}
	writer := usecase.NewManagement(postgresql.NewManagement(f.db))
	writer.EnableLookWrites()
	saved, err := writer.SaveBrandPage(ctx, f.owner, f.brand, 0, draft)
	pvmCheck(t, err)
	read, err := f.m.EditBrandPage(ctx, f.owner, f.brand)
	pvmCheck(t, err)
	if read.LookWrites || read.Draft.Blocks[4].Look.Pins[0].ProductID != f.product {
		t.Fatal("read-only look")
	}
	if _, err = f.m.PublishBrandPage(ctx, f.owner, f.brand, saved.Revision); !errors.Is(err, usecase.ErrBrandPageWritesLimited) {
		t.Fatalf("disabled publish: %v", err)
	}
	if _, err = writer.PublishBrandPage(ctx, f.owner, f.brand, saved.Revision); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatalf("missing photo: %v", err)
	}
	invalid := func() {
		t.Helper()
		if _, err := writer.SaveBrandPage(ctx, f.owner, f.brand, saved.Revision, draft); !errors.Is(err, entities.ErrInvalidValue) {
			t.Fatalf("accepted invalid look: %v", err)
		}
	}
	look.Pins = append(look.Pins, pin)
	invalid()
	look.Pins = look.Pins[:1]
	look.Pins[0].X = nil
	invalid()
	look.Pins[0] = pin
	look.Pins[0].ProductID += 100
	invalid()
	look.Pins[0] = pin
	_, err = f.m.ChangeProduct(ctx, f.owner, f.product, usecase.ProductPatch{}, "unpublish")
	pvmCheck(t, err)
	// A pin already stored in this block can survive an unrelated edit.
	draft.Blocks[0].Layout = "split"
	saved, err = writer.SaveBrandPage(ctx, f.owner, f.brand, saved.Revision, draft)
	pvmCheck(t, err)
	read, err = f.m.EditBrandPage(ctx, f.owner, f.brand)
	pvmCheck(t, err)
	retained := read.Draft.Blocks[4].Look.Pins[0]
	if read.Draft.Blocks[0].Layout != "split" || retained.ProductID != pin.ProductID || *retained.X != center || *retained.Y != center {
		t.Fatal("lost edit or saved pin")
	}
	moved := 0.75
	look.Pins[0].X = &moved
	invalid()
	look.Pins[0] = pin
	draft.Blocks[4].ID = "other-look"
	invalid()
	draft.Blocks[4].ID = "look"
	look.Pins = []entities.LookPin{}
	saved, err = writer.SaveBrandPage(ctx, f.owner, f.brand, saved.Revision, draft)
	pvmCheck(t, err)
	// Once removed, the unavailable product cannot be added back.
	look.Pins = []entities.LookPin{pin}
	invalid()
}

func TestPostgresBrandPagePhoneLayout(t *testing.T) {
	db := testDB(t)
	migrate(t, db)
	ctx := context.Background()
	owner := managedUser(t, usecase.NewUsers(postgresql.NewUsers(db)), "phone_owner")
	service := usecase.NewManagement(postgresql.NewManagement(db))
	brand, err := service.CreateBrand(ctx, owner, "Phone layout", "phone-layout")
	if err != nil {
		t.Fatal(err)
	}
	id := brand.ID()
	state, err := service.EditBrandPage(ctx, owner, id)
	if err != nil {
		t.Fatal(err)
	}
	legacy := state.Draft
	save := func(draft entities.BrandPageConfig) {
		t.Helper()
		state, err = service.SaveBrandPage(ctx, owner, id, state.Revision, draft)
		if err != nil {
			t.Fatal(err)
		}
	}
	save(legacy)
	state, err = service.PublishBrandPage(ctx, owner, id, state.Revision)
	if err != nil {
		t.Fatal(err)
	}
	draft := legacy
	draft.PhoneLayout = &entities.BrandPhoneLayout{Mode: "separate", BlockIDs: []string{}}
	save(draft)
	if _, err = service.PublishBrandPage(ctx, owner, id, state.Revision); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatal("empty phone publication", err)
	}
	state, err = service.EditBrandPage(ctx, owner, id)
	if err != nil || state.Published == nil || state.Published.PhoneLayout != nil || state.Draft.PhoneLayout == nil || state.Draft.PhoneLayout.BlockIDs == nil {
		t.Fatal("snapshot isolation", err)
	}
	draft.PhoneLayout = &entities.BrandPhoneLayout{Mode: "shared", BlockIDs: []string{"products", "hero", "story"}}
	save(draft)
	if _, err = service.SaveBrandPage(ctx, owner, id, state.Revision, legacy); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal("legacy client erased phone draft", err)
	}
	state, err = service.EditBrandPage(ctx, owner, id)
	if err != nil || state.Draft.PhoneLayout == nil || len(state.Draft.PhoneLayout.BlockIDs) != 3 {
		t.Fatal("missing retained phone", err)
	}
	state.Draft.PhoneLayout.Mode = "separate"
	save(state.Draft)
	live, err := service.PublishBrandPage(ctx, owner, id, state.Revision)
	if err != nil || live.Published == nil || live.Published.PhoneLayout == nil || live.Published.PhoneLayout.BlockIDs[0] != "products" || live.Published.Blocks[0].ID != "hero" {
		t.Fatal("phone and desktop order", err)
	}
}
