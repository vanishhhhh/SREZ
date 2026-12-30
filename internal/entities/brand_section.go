package entities

import "slices"

const BrandPageCustom BrandPageBlockType = "custom-section"

type CustomSection struct {
	PhotoSurface LocalSurface  `json:"photo_surface,omitempty"`
	Photo        *int64        `json:"photo,omitempty"`
	Slots        []SectionSlot `json:"slots"`
	PhoneOrder   string        `json:"phoneOrder"`
	Right        bool          `json:"right"`
	Layout       string        `json:"layout"`
	Overlay      bool          `json:"overlay"`
	Align        string        `json:"align"`
	Space        string        `json:"space"`
	Surface      string        `json:"surface"`
	Mobile       string        `json:"mobile"`
	Parts        []SectionPart `json:"parts"`
}

type SectionSlot struct {
	PhotoSurface LocalSurface `json:"photo_surface,omitempty"`
	ID           int          `json:"id"`
	Image        bool         `json:"image"`
	Text         string       `json:"text"`
	Photo        *int64       `json:"photo,omitempty"`
}

type SectionPart struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	Value     string `json:"value"`
	ProductID *int64 `json:"productID,omitempty"`
}

func sectionID(id *int64) bool { return id == nil || (*id > 0 && *id <= MaxBrandPageRevision) }

func (s *CustomSection) valid() bool {
	if s == nil || !s.PhotoSurface.valid() || !sectionID(s.Photo) || len(s.Slots) != 3 || s.Parts == nil || len(s.Parts) > 12 ||
		!pagePreset(s.Layout, "50/50", "70/30", "Во всю ширину", "Три колонки") ||
		!pagePreset(s.PhoneOrder, "123", "132", "213", "231", "312", "321") ||
		!pagePreset(s.Align, "Слева", "По центру", "Справа") ||
		!pagePreset(s.Space, "Компактные", "Обычные", "Большие") ||
		!pagePreset(s.Surface, "Песок", "Белый", "Графит") ||
		!pagePreset(s.Mobile, "Фото первым", "Текст первым") {
		return false
	}
	for i, slot := range s.Slots {
		if slot.ID != i+1 || !slot.PhotoSurface.valid() || !sectionID(slot.Photo) || !pageText(slot.Text, 240) {
			return false
		}
	}
	seen := map[int64]bool{}
	for _, part := range s.Parts {
		limit, ok := map[string]int{"heading": 90, "text": 500, "button": 40, "product": 0}[part.Kind]
		if !ok || part.ID <= 0 || part.ID > MaxBrandPageRevision || seen[part.ID] || !pageText(part.Value, limit) || !sectionID(part.ProductID) || (part.Kind == "product") != (part.ProductID != nil) {
			return false
		}
		seen[part.ID] = true
	}
	return true
}

// PublicView removes inactive photo references without changing either editor snapshot.
func (p BrandPageConfig) PublicView() BrandPageConfig {
	if p.PhoneLayout != nil && p.PhoneLayout.Mode == "shared" {
		p.PhoneLayout = nil
	}
	for i, block := range p.Blocks {
		if block.Custom == nil {
			continue
		}
		p.Blocks = slices.Clone(p.Blocks)
		section := *block.Custom
		section.Slots = slices.Clone(section.Slots)
		columns := section.Layout == "Три колонки"
		if columns {
			section.Photo = nil
			section.PhotoSurface = ""
		}
		for j, slot := range section.Slots {
			if !columns || !slot.Image {
				section.Slots[j].Photo = nil
				section.Slots[j].PhotoSurface = ""
			}
		}
		p.Blocks[i].Custom = &section
	}
	return p
}
