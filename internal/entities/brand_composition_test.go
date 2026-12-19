package entities

import "testing"

func TestBrandCompositionSchemas(t *testing.T) {
	page := DefaultBrandPage(BrandAppearance{})
	story := page.Blocks[1]
	for _, version := range []int{1, 2} {
		page.SchemaVersion = version
		if err := page.Validate(); err != nil {
			t.Fatal(err)
		}
	}
	story.Layout = "editorial-reversed"
	story.Composition = &BrandComposition{Spacing: "spacious", Vertical: "center", TextWidth: "narrow"}
	story.Content.Images = []BrandPageImage{{MediaID: 17}}
	page.Blocks[1] = story
	if page.Validate() == nil {
		t.Fatal("V2 accepted V3 composition")
	}
	page.SchemaVersion = 3
	if err := page.Validate(); err != nil {
		t.Fatal(err)
	}
	if ids := page.MediaIDs(); len(ids) != 1 || ids[0] != 17 {
		t.Fatal(ids)
	}
	story.Composition.Vertical = "absolute"
	if page.Validate() == nil {
		t.Fatal("arbitrary alignment accepted")
	}
	page.Blocks = append(page.Blocks[:1], page.Blocks[2:]...)
	if err := page.Validate(); err != nil {
		t.Fatal(err)
	}
	page.SchemaVersion = 2
	if page.Validate() == nil {
		t.Fatal("V2 accepted a missing story")
	}
}

func TestBrandCompositionMobileOrder(t *testing.T) {
	page := DefaultBrandPage(BrandAppearance{})
	page.SchemaVersion = 4
	pair := BrandPageBlock{ID: "pair", Type: BrandPagePhotoText, Layout: "photo-right", Content: BrandPageContent{Source: "editorial", Images: []BrandPageImage{{MediaID: 7}}}}
	page.Blocks = []BrandPageBlock{pair, page.Blocks[2]}
	for _, order := range []string{"", "photo-first", "text-first"} {
		page.Blocks[0].Composition = &BrandComposition{MobileOrder: order}
		if err := page.Validate(); err != nil {
			t.Fatal(order, err)
		}
	}
	page.Blocks[0].Composition.MobileOrder = "reverse"
	if page.Validate() == nil {
		t.Fatal("invalid phone order accepted")
	}
	page.Blocks[0].Composition = nil
	page.Blocks[1].Composition = &BrandComposition{MobileOrder: "photo-first"}
	if page.Validate() == nil {
		t.Fatal("phone order accepted on products")
	}
}
