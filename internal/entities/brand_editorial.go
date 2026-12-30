package entities

import (
	"slices"
	"unicode"
	"unicode/utf8"
)

const (
	BrandPageImageBlock BrandPageBlockType = "image"
	BrandPagePhotoText  BrandPageBlockType = "photo-text"
	BrandPageHorizontal BrandPageBlockType = "horizontal-gallery"
	BrandPageVertical   BrandPageBlockType = "vertical-gallery"
	BrandPageGrid       BrandPageBlockType = "editorial-grid"
	BrandPageText       BrandPageBlockType = "text"
)

type BrandPageCrop struct {
	X *float64 `json:"x"`
	Y *float64 `json:"y"`
}

type BrandPageImage struct {
	Surface    LocalSurface   `json:"surface,omitempty"`
	MediaID    int64          `json:"media_id"`
	Ratio      string         `json:"ratio"`
	Alt        string         `json:"alt,omitempty"`
	Crop       *BrandPageCrop `json:"crop,omitempty"`
	MobileCrop *BrandPageCrop `json:"mobile_crop,omitempty"`
}

func (p BrandPageConfig) MediaIDs() []int64 {
	var ids []int64
	for _, block := range p.Blocks {
		if block.Video != nil && block.Video.Cover != nil {
			ids = append(ids, *block.Video.Cover)
		}
		if block.Look != nil && block.Look.Photo != nil {
			ids = append(ids, *block.Look.Photo)
		}
		// Retain inactive layout photos too, so switching layouts is lossless.
		if section := block.Custom; section != nil {
			if section.Photo != nil {
				ids = append(ids, *section.Photo)
			}
			for _, slot := range section.Slots {
				if slot.Photo != nil {
					ids = append(ids, *slot.Photo)
				}
			}
		}
		if c := block.Campaign; c != nil {
			for _, id := range []*int64{c.DesktopMediaID, c.MobileMediaID} {
				if id != nil {
					ids = append(ids, *id)
				}
			}
		}
		for _, image := range block.Content.Images {
			ids = append(ids, image.MediaID)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids)
}

func (b BrandPageBlock) systemBlock() bool {
	switch b.Type {
	case BrandPageHero, BrandPageStory, BrandPageProducts, BrandPageContacts, BrandPageCustom, BrandPageLook, BrandPageVideo, BrandPageCollection:
		return true
	}
	return false
}

// ValidSelectionIDs accepts an empty editor selection and at most three distinct browser-safe IDs.
func ValidSelectionIDs(ids []int64) bool {
	if len(ids) > 3 {
		return false
	}
	seen := map[int64]bool{}
	for _, id := range ids {
		if id < 1 || id > MaxBrandPageRevision || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

func pageText(text string, maxRunes int) bool {
	if utf8.RuneCountInString(text) > maxRunes {
		return false
	}
	for _, r := range text {
		if unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' {
			return false
		}
	}
	return true
}

func pagePreset(value string, options ...string) bool { return slices.Contains(options, value) }

func (c *BrandPageCrop) valid() bool {
	return c == nil || c.X != nil && c.Y != nil && *c.X >= 0 && *c.X <= 1 && *c.Y >= 0 && *c.Y <= 1
}

func (i BrandPageImage) valid() bool {
	return i.Surface.valid() && i.MediaID > 0 && i.MediaID <= MaxBrandPageRevision &&
		pagePreset(i.Ratio, "", "square", "portrait", "landscape", "wide") &&
		i.Crop.valid() && i.MobileCrop.valid() && pageText(i.Alt, 160)
}

func (b BrandPageBlock) validForVersion(version int) bool {
	if !b.Surface.valid() || (b.Type == BrandPageVideo && b.Surface != "") {
		return false
	}
	if b.Content.ProductIDs != nil && b.Type != BrandPageCollection {
		return false
	}
	if b.Type == BrandPageVideo {
		c, v := b.Content, b.Video
		return version >= BrandPageEditorialVersion && b.Layout == "video" && c.Source == "video" && v != nil &&
			(v.Clip == nil || *v.Clip > 0 && *v.Clip <= MaxBrandPageRevision) &&
			(v.Cover == nil || *v.Cover > 0 && *v.Cover <= MaxBrandPageRevision) &&
			len(c.Images) == 0 && c.Text == "" && c.Title == "" && c.Gap == "" && c.Size == "" && c.Columns == "" && c.Align == "" &&
			b.Look == nil && b.Custom == nil && b.Campaign == nil && b.Catalog == nil && b.Style == nil && b.PhotoGrid == nil && b.Composition == nil && b.SectionStyle == nil
	}
	if b.Video != nil {
		return false
	}
	if b.Type == BrandPageLook {
		c := b.Content
		return version >= BrandPageEditorialVersion && b.Layout == "look" && c.Source == "look" &&
			len(c.Images) == 0 && c.Text == "" && c.Title == "" && c.Gap == "" && c.Size == "" && c.Columns == "" && c.Align == "" &&
			b.Custom == nil && b.Campaign == nil && b.Catalog == nil && b.Style == nil && b.PhotoGrid == nil && b.Composition == nil && b.SectionStyle == nil && b.Look.valid()
	}
	if b.Look != nil {
		return false
	}
	if b.Type == BrandPageCustom {
		c := b.Content
		return version >= BrandPageEditorialVersion && b.Layout == "section" && c.Source == "custom" && len(c.Images) == 0 && c.Text == "" && c.Title == "" && c.Gap == "" && c.Size == "" && c.Columns == "" && c.Align == "" && b.Campaign == nil && b.Catalog == nil && b.Style == nil && b.PhotoGrid == nil && b.Composition == nil && b.SectionStyle == nil && b.Custom.valid()
	}
	if b.Custom != nil {
		return false
	}
	identity := version >= BrandPageVisualIdentityVersion
	if b.Style != nil && (version < BrandPageGlobalStyleVersion || !b.Style.validFor(b.Type)) {
		return false
	}
	if b.PhotoGrid != nil && (!identity || b.Type != BrandPageGrid || !b.PhotoGrid.valid(b.Layout)) {
		return false
	}
	if b.SectionStyle != nil && (!identity || (b.systemBlock() && b.Type != BrandPageStory) || !b.SectionStyle.valid()) {
		return false
	}
	if b.Catalog != nil && (!identity || b.Type != BrandPageProducts || !b.Catalog.valid()) {
		return false
	}
	if identity && b.Type == BrandPageHero {
		return b.validCampaign() && (b.Campaign.Direction == nil || version == BrandPageGlobalStyleVersion && b.Campaign.Direction.valid(b.Layout))
	}
	if b.Campaign != nil {
		return false
	}
	if c := b.Composition; c != nil {
		hasText := b.Type == BrandPageStory || b.Type == BrandPagePhotoText || b.Type == BrandPageText
		if version < BrandPageCompositionVersion ||
			(c.MobileOrder != "" && (b.Type != BrandPagePhotoText || !pagePreset(c.MobileOrder, "photo-first", "text-first"))) ||
			!pagePreset(c.Spacing, "", "compact", "default", "spacious") ||
			!pagePreset(c.Vertical, "", "top", "center", "bottom") ||
			(c.Vertical != "" && b.Type != BrandPageStory && b.Type != BrandPagePhotoText) ||
			!pagePreset(c.TextWidth, "", "narrow", "regular", "wide") || (c.TextWidth != "" && !hasText) {
			return false
		}
	}
	if version >= BrandPageCompositionVersion && b.Type == BrandPageStory {
		c := b.Content
		return c.Source == "brand_story" && pagePreset(string(b.Layout), "text", "centered", "split", "split-reversed", "editorial", "editorial-reversed", "stacked") &&
			pagePreset(c.Align, "", "start", "center", "end") && len(c.Images) <= 1 &&
			(len(c.Images) == 0 || b.Layout != "text" && c.Images[0].valid()) &&
			c.Title == "" && c.Text == "" && c.Size == "" && c.Gap == "" && c.Columns == ""
	}

	c := b.Content
	if b.Type == BrandPageCollection {
		return version >= BrandPageEditorialVersion && b.Layout == "grid" && c.Source == "brand_selection" &&
			pageText(c.Title, 90) && len(c.Images) == 0 && c.Text == "" && c.Align == "" && c.Gap == "" && c.Columns == "" && c.Size == "" && ValidSelectionIDs(c.ProductIDs)
	}
	if b.systemBlock() {
		if !b.validComposition() || len(c.Images) != 0 || c.Title != "" || c.Text != "" || c.Align != "" || c.Gap != "" || c.Columns != "" {
			return false
		}
		return c.Size == "" || version >= BrandPageEditorialVersion && b.Type == BrandPageHero && pagePreset(c.Size, "compact", "medium", "large", "viewport")
	}
	if version < BrandPageEditorialVersion || c.Source != "editorial" || !pageText(c.Title, 100) || !pageText(c.Text, 1200) {
		return false
	}
	n := len(c.Images)
	if n > 8 {
		return false
	}
	for _, i := range c.Images {
		if !i.valid() {
			return false
		}
	}
	align := pagePreset(c.Align, "", "start", "center", "end")
	size := pagePreset(c.Size, "", "compact", "medium", "large", "viewport")
	gap := pagePreset(c.Gap, "", "tight", "normal", "loose")
	switch b.Type {
	case BrandPageImageBlock:
		return n == 1 && (pagePreset(string(b.Layout), "full-width", "contained", "portrait", "landscape") || version == BrandPageGlobalStyleVersion && b.Layout == "fullscreen") && align && size && c.Title == "" && c.Gap == "" && c.Columns == ""
	case BrandPagePhotoText:
		return n == 1 && (pagePreset(string(b.Layout), "photo-left", "photo-right", "stacked") || version >= BrandPageCompositionVersion && b.Layout == "text-first" || version == BrandPageGlobalStyleVersion && b.Layout == "alternating") && align && (pagePreset(c.Columns, "", "equal", "wide-photo", "wide-text") ||
			identity && (pagePreset(string(b.Layout), "photo-left", "photo-right") || version == BrandPageGlobalStyleVersion && b.Layout == "alternating") &&
				pagePreset(c.Columns, "photo-55", "photo-65", "photo-70", "text-55", "text-65", "text-70")) && c.Size == "" && c.Gap == ""
	case BrandPageHorizontal:
		return n >= 2 && pagePreset(string(b.Layout), "carousel") && c.Align == "" && pagePreset(c.Size, "", "compact", "medium", "large") && gap && c.Columns == "" && c.Text == ""
	case BrandPageVertical:
		return n >= 2 && b.Layout == "stacked" && c.Align == "" && c.Size == "" && gap && c.Columns == "" && c.Text == ""
	case BrandPageGrid:
		need := 3
		if b.Layout == "diptych" || b.Layout == "unequal" {
			need = 2
		}
		return n == need && (pagePreset(string(b.Layout), "feature", "diptych", "wide-top", "asymmetric") || version >= BrandPageCompositionVersion && pagePreset(string(b.Layout), "unequal", "staggered") || version == BrandPageGlobalStyleVersion && b.Layout == "lookbook") && c.Align == "" && c.Size == "" && gap && c.Columns == "" && c.Text == ""
	case BrandPageText:
		return n == 0 && b.Layout == "text" && align && (c.Title != "" || c.Text != "") && c.Size == "" && c.Gap == "" && c.Columns == ""
	}
	return false
}
