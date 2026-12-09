package entities

import "testing"

func TestBrandHeroDirectionV5(t *testing.T) {
	id := int64(21)
	damage := 81
	opacity := 0
	base := BrandPageCampaign{Heading: "brand", DesktopMediaID: &id}
	for _, tc := range []struct {
		name      string
		version   int
		direction *BrandHeroDirection
		want      bool
	}{
		{"V4 legacy", 4, nil, true},
		{"V4 rejects V5", 4, &BrandHeroDirection{CTA: "Каталог"}, false},
		{"inherit with explicit zero", 5, &BrandHeroDirection{CTA: "Каталог", Desktop: &BrandHeroTreatment{Size: "large", Color: "#123456"}, Mobile: &BrandHeroTreatment{Overlay: &opacity, Horizontal: "start", Button: "outline"}}, true},
		{"opacity bounds", 5, &BrandHeroDirection{Mobile: &BrandHeroTreatment{Overlay: &damage}}, false},
		{"desktop duplicate", 5, &BrandHeroDirection{Desktop: &BrandHeroTreatment{Overlay: &opacity}}, false},
		{"unsafe font", 5, &BrandHeroDirection{Desktop: &BrandHeroTreatment{Font: "url(example.test)"}}, false},
		{"invalid color", 5, &BrandHeroDirection{Mobile: &BrandHeroTreatment{Color: "blue"}}, false},
		{"control in CTA", 5, &BrandHeroDirection{CTA: "К\nаталог"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page := DefaultBrandPage(BrandAppearance{})
			page.SchemaVersion = tc.version
			campaign := base
			campaign.Direction = tc.direction
			page.Blocks[0].Campaign = &campaign
			page.Blocks[0].Content.Source = "campaign"
			if err := page.Validate(); (err == nil) != tc.want {
				t.Fatalf("unexpected validation: %v", err)
			}
		})
	}
}
