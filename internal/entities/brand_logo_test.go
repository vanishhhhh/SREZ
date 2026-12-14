package entities

import (
	"strings"
	"testing"
)

func TestBrandLogoV5(t *testing.T) {
	page := DefaultBrandPage(BrandAppearance{})
	page.Blocks = page.Blocks[1:]
	good := BrandLogoIdentity{Mode: "image", Text: &BrandLogoText{Value: "Линия Atelier", Font: "serif", Case: "upper", Color: "#751133"}, Frame: &BrandLogoStyle{Shape: "circle"}}
	page.Logo = &good
	page.SchemaVersion = 4
	if page.Validate() == nil {
		t.Fatal("accepted logo on V4")
	}
	page.SchemaVersion = 5
	if err := page.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []BrandLogoIdentity{
		{Mode: "external"}, {Mode: "text", Text: &BrandLogoText{Value: strings.Repeat("Я", 81)}},
		{Mode: "text", Text: &BrandLogoText{Value: "a\nb"}}, {Mode: "text", Text: &BrandLogoText{Font: "url(example.test)"}},
		{Mode: "text", Text: &BrandLogoText{Size: "200px"}}, {Mode: "text", Text: &BrandLogoText{Color: "red"}},
		{Mode: "text", Text: &BrandLogoText{Tracking: "10em"}}, {Mode: "text", Frame: &BrandLogoStyle{Shape: "polygon"}},
	} {
		page.Logo = &bad
		if page.Validate() == nil {
			t.Errorf("accepted invalid identity: %+v", bad)
		}
	}
}
