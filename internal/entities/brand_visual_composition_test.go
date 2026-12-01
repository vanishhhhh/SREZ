package entities

import "testing"

func TestBrandVisualCompositionContract(t *testing.T) {
	v4 := func() BrandPageConfig {
		p := DefaultBrandPage(BrandAppearance{})
		p.SchemaVersion = 4
		p.Typography = &BrandTypography{Preset: "architectural", HeadingFont: "sans", BodyFont: "serif"}
		p.Header = &BrandPageHeader{Mode: "standard", Logo: &BrandLogoStyle{Shape: "wide", Border: "#000000"}}
		p.Blocks[0].Content.Source = "campaign"
		p.Blocks[0].Layout = "typographic"
		p.Blocks[0].Campaign = &BrandPageCampaign{Heading: "logo", Logo: &BrandLogoStyle{Shape: "native"}}
		p.Blocks = append(p.Blocks, BrandPageBlock{
			ID: "gallery", Type: BrandPageGrid, Layout: "unequal",
			Content:      BrandPageContent{Source: "editorial", Images: []BrandPageImage{{MediaID: 1}, {MediaID: 2}}},
			PhotoGrid:    &BrandPhotoGrid{Columns: "55-45", Mirror: true, Offset: "second"},
			SectionStyle: &BrandSectionStyle{Mode: "custom", Background: "#ffffff", Text: "#171716", Width: "full"},
		})
		return p
	}
	p := v4()
	if err := p.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		edit func(*BrandPageConfig)
	}{
		{"unknown font", func(p *BrandPageConfig) { p.Typography.HeadingFont = "remote" }},
		{"invalid logo background", func(p *BrandPageConfig) { p.Header.Logo.Background = "#1234" }},
		{"logo without heading", func(p *BrandPageConfig) { p.Blocks[0].Campaign.Heading = "brand" }},
		{"unit grid ratio", func(p *BrandPageConfig) { p.Blocks[4].PhotoGrid.Columns = "85-15" }},
		{"three-photo staggered columns", func(p *BrandPageConfig) { p.Blocks[4].Layout = "staggered" }},
		{"inherited surface with custom text", func(p *BrandPageConfig) { p.Blocks[4].SectionStyle.Mode = "inherit" }},
		{"catalog section style", func(p *BrandPageConfig) { p.Blocks[2].SectionStyle = &BrandSectionStyle{Mode: "inherit"} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := v4()
			tc.edit(&p)
			if err := p.Validate(); err == nil {
				t.Fatal("invalid visual composition accepted")
			}
		})
	}
	old := DefaultBrandPage(BrandAppearance{})
	for version := 1; version <= 3; version++ {
		old.SchemaVersion = version
		old.Typography = nil
		if err := old.Validate(); err != nil {
			t.Fatal(err)
		}
		old.Typography = &BrandTypography{Preset: "editorial"}
		if old.Validate() == nil {
			t.Fatalf("V%d accepted typography", version)
		}
	}
}
