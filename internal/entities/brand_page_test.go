package entities

import "testing"

func TestBrandPageValidation(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*BrandPageConfig)
	}{
		{"version", func(p *BrandPageConfig) { p.SchemaVersion = 4 }},
		{"duplicate ID", func(p *BrandPageConfig) { p.Blocks[1].ID = p.Blocks[0].ID }},
		{"invalid ID size", func(p *BrandPageConfig) { p.Blocks[0].ID += "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }},
		{"layout", func(p *BrandPageConfig) { p.Blocks[0].Layout = "grid" }},
		{"unknown type", func(p *BrandPageConfig) { p.Blocks[3].Type = "gallery" }},
		{"missing products", func(p *BrandPageConfig) { p.Blocks = append(p.Blocks[:2], p.Blocks[3]) }},
		{"too many blocks", func(p *BrandPageConfig) { p.Blocks = append(p.Blocks, p.Blocks[3]) }},
		{"untrusted source", func(p *BrandPageConfig) { p.Blocks[0].Content.Source = "https://example.test/a" }},
		{"invalid appearance", func(p *BrandPageConfig) { p.Appearance.TextColor = "url(https://example.test/a)" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page := DefaultBrandPage(BrandAppearance{})
			tc.change(&page)
			if page.Validate() == nil {
				t.Fatal("invalid configuration accepted")
			}
		})
	}
	page := DefaultBrandPage(BrandAppearance{TextColor: "#ffffffff"})
	page.Blocks = page.Blocks[:3]
	page.Blocks[0], page.Blocks[2] = page.Blocks[2], page.Blocks[0]
	if err := page.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestBrandPageSelection(t *testing.T) {
	page := DefaultBrandPage(BrandAppearance{})
	page.SchemaVersion = BrandPageEditorialVersion
	block := BrandPageBlock{ID: "selection", Type: "collection", Layout: "grid", Content: BrandPageContent{Source: "brand_selection", Title: "Выбор марки"}}
	page.Blocks = append(page.Blocks, block)
	for _, tc := range []struct {
		ids   []int64
		valid bool
	}{
		{nil, true}, {[]int64{8, 3, 6}, true}, {[]int64{1, 1}, false}, {[]int64{0}, false}, {[]int64{-1}, false}, {[]int64{MaxBrandPageRevision + 1}, false}, {[]int64{1, 2, 3, 4}, false},
	} {
		page.Blocks[4].Content.ProductIDs = tc.ids

		if (page.Validate() == nil) != tc.valid {
			t.Errorf("wrong validity for %v", tc.ids)
		}
	}
	page.Blocks[4] = block
	block.ID = "more"
	page.Blocks = append(page.Blocks, block)
	if page.Validate() == nil {
		t.Fatal("duplicate selection accepted")
	}
}
