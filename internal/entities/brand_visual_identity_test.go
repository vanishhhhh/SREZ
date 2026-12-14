package entities

import (
	"slices"
	"testing"
)

func TestBrandPageVisualIdentity(t *testing.T) {
	makePage := func() BrandPageConfig {
		page := DefaultBrandPage(BrandAppearance{})
		page.SchemaVersion = BrandPageVisualIdentityVersion
		desktop, mobile, noOverlay := int64(32), int64(33), 0
		page.Header = &BrandPageHeader{Mode: "custom", Background: "#161616", Text: "#ffffff", Border: "none"}
		page.Blocks[0].Content.Source = "campaign"
		page.Blocks[0].Campaign = &BrandPageCampaign{
			DesktopMediaID: &desktop, MobileMediaID: &mobile, Overlay: &noOverlay, Heading: "brand",
		}
		page.Blocks[2].Catalog = &BrandPageCatalog{Mode: "inherit", Card: "transparent", Border: "show"}
		return page
	}
	for _, layout := range []BrandPageLayout{"full-width", "split-left", "split-right", "typographic"} {
		page := makePage()
		page.Blocks[0].Layout = layout
		ids := []int64{32, 33}
		if layout == "typographic" {
			page.Blocks[0].Campaign = &BrandPageCampaign{Heading: "custom", Title: "Campaign"}
			ids = nil
		}
		if err := page.Validate(); err != nil || !slices.Equal(page.MediaIDs(), ids) {
			t.Fatalf("%s: ids=%v err=%v", layout, page.MediaIDs(), err)
		}
	}
	page := makePage()
	page.Blocks = page.Blocks[2:3]
	if err := page.Validate(); err != nil {
		t.Fatal("catalog-only V4", err)
	}
	for _, tc := range []struct {
		name   string
		change func(*BrandPageConfig)
	}{
		{"wrong version", func(p *BrandPageConfig) { p.SchemaVersion = 3 }},
		{"missing catalog", func(p *BrandPageConfig) { p.Blocks = p.Blocks[:1] }},
		{"duplicate hero", func(p *BrandPageConfig) {
			duplicate := p.Blocks[0]
			duplicate.ID = "other-hero"
			p.Blocks = append(p.Blocks, duplicate)
		}},
		{"missing desktop photo", func(p *BrandPageConfig) { p.Blocks[0].Campaign.DesktopMediaID = nil }},
		{"missing custom title", func(p *BrandPageConfig) { p.Blocks[0].Campaign.Heading = "custom" }},
		{"hidden alignment", func(p *BrandPageConfig) {
			p.Blocks[0].Campaign.Heading, p.Blocks[0].Campaign.Horizontal = "hidden", "center"
		}},
		{"typographic photo", func(p *BrandPageConfig) { p.Blocks[0].Layout = "typographic" }},
		{"invalid crop", func(p *BrandPageConfig) {
			x, y := 0.5, 1.1
			p.Blocks[0].Campaign.MobileCrop = &BrandPageCrop{X: &x, Y: &y}
		}},
		{"invalid overlay", func(p *BrandPageConfig) {
			value := 81
			p.Blocks[0].Campaign.Overlay = &value
		}},
		{"invalid header colour", func(p *BrandPageConfig) { p.Header.Background = "#aaaaaa80" }},
		{"invalid card preset", func(p *BrandPageConfig) { p.Blocks[2].Catalog.Card = "auto" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page := makePage()
			tc.change(&page)
			if err := page.Validate(); err == nil {
				t.Fatal("invalid config accepted")
			}
		})
	}
}

func TestBrandPageGlobalStyleValidation(t *testing.T) {
	for _, tc := range []struct {
		name    string
		version int
		theme   *BrandGlobalStyle
		hero    *BrandBlockStyle
		catalog *BrandBlockStyle
		valid   bool
	}{
		{name: "V4 intact", version: 4, valid: true},
		{name: "V4 global style forbidden", version: 4, theme: &BrandGlobalStyle{Spacing: "compact"}},
		{name: "V4 block override forbidden", version: 4, catalog: &BrandBlockStyle{Button: "soft"}},
		{name: "V5 without edits", version: 5, valid: true},
		{name: "V5 bounded overrides", version: 5, theme: &BrandGlobalStyle{Spacing: "spacious", Button: "filled"}, catalog: &BrandBlockStyle{Button: "outline", Mobile: &BrandGlobalStyle{Spacing: "default", Button: "soft"}}, valid: true},
		{name: "CSS token rejected", version: 5, theme: &BrandGlobalStyle{Spacing: "100px"}},
		{name: "custom button rejected", version: 5, catalog: &BrandBlockStyle{Button: "url(https://example.test)"}},
		{name: "unsupported hero button", version: 5, hero: &BrandBlockStyle{Button: "soft"}},
		{name: "unsupported mobile hero rhythm", version: 5, hero: &BrandBlockStyle{Mobile: &BrandGlobalStyle{Spacing: "compact"}}},
		{name: "unsupported mobile hero button", version: 5, hero: &BrandBlockStyle{Mobile: &BrandGlobalStyle{Button: "outline"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page := DefaultBrandPage(BrandAppearance{})
			page.SchemaVersion = tc.version
			page.Style = tc.theme
			page.Blocks[0].Layout = "typographic"
			page.Blocks[0].Content.Source = "campaign"
			page.Blocks[0].Campaign = &BrandPageCampaign{Heading: "brand"}
			page.Blocks[0].Style = tc.hero
			page.Blocks[2].Style = tc.catalog
			if err := page.Validate(); (err == nil) != tc.valid {
				t.Fatalf("unexpected validation result: %v", err)
			}
		})
	}
}
