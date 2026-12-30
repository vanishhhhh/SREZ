package entities

import (
	"encoding/json"
	"testing"
)

func TestLocalSurfaces(t *testing.T) {
	p := DefaultBrandPage(BrandAppearance{})
	p.Surface = "liquid-glass"
	if p.HasLocalSurfaces() || p.Validate() != nil {
		t.Fatal("legacy glass")
	}
	p.HeaderSurface = "standard"
	if !p.HasLocalSurfaces() || p.Validate() != nil {
		t.Fatal("header override")
	}
	p.HeaderSurface = ""
	p.Blocks[0].Surface = "standard"
	if !p.HasLocalSurfaces() || p.Validate() != nil {
		t.Fatal("block override")
	}
	p.Blocks[0].Surface = "unknown"
	if p.Validate() == nil {
		t.Fatal("invalid block override")
	}
	p.Blocks[0].Surface = ""
	p.SchemaVersion = 3
	images := []BrandPageImage{{MediaID: 42, Surface: "liquid-glass"}, {MediaID: 42, Surface: "standard"}}
	p.Blocks = append(p.Blocks, BrandPageBlock{ID: "photos", Type: BrandPageHorizontal, Layout: "carousel", Content: BrandPageContent{Source: "editorial", Images: images}})
	if !p.HasLocalSurfaces() || p.Validate() != nil {
		t.Fatal("independent image overrides")
	}
	images[0], images[1] = images[1], images[0]
	data, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	var saved BrandPageConfig
	if err = json.Unmarshal(data, &saved); err != nil || saved.Blocks[len(saved.Blocks)-1].Content.Images[0].Surface != "standard" {
		t.Fatal("reordered image lost override", err)
	}
	images[1].Surface = "unknown"
	if p.Validate() == nil {
		t.Fatal("invalid image override")
	}
	for _, raw := range []string{"null", `""`, `"glass"`, "false", "1", "{}"} {
		var value LocalSurface
		if json.Unmarshal([]byte(raw), &value) == nil {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestLocalSurfacesOnPhotoSlots(t *testing.T) {
	id := int64(42)
	section := &CustomSection{Layout: "Три колонки", Photo: &id, PhotoSurface: "standard", Slots: []SectionSlot{
		{ID: 1, Image: true, Photo: &id, PhotoSurface: "liquid-glass"},
		{ID: 2, Photo: &id, PhotoSurface: "standard"},
	}}
	p := BrandPageConfig{Blocks: []BrandPageBlock{{Custom: section}}}
	if !p.HasLocalSurfaces() {
		t.Fatal("old client would drop custom surfaces")
	}
	public := p.PublicView().Blocks[0].Custom
	if public.PhotoSurface != "" || public.Slots[0].PhotoSurface != "liquid-glass" || public.Slots[1].PhotoSurface != "" || section.Slots[1].PhotoSurface != "standard" {
		t.Fatal("public view must filter only inactive settings without mutating draft")
	}
	p.Blocks[0] = BrandPageBlock{Look: &BrandLook{Photo: &id, PhotoSurface: "liquid-glass"}}
	if !p.HasLocalSurfaces() {
		t.Fatal("old client would drop look frame")
	}
}
