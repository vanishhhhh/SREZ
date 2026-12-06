package entities

import (
	"regexp"
	"strings"
)

type BrandPageHeader struct {
	Logo       *BrandLogoStyle `json:"logo,omitempty"`
	Mode       string          `json:"mode"`
	Background string          `json:"background,omitempty"`
	Text       string          `json:"text,omitempty"`
	Border     string          `json:"border,omitempty"`
}

type BrandPageCatalog struct {
	Mode       string `json:"mode"`
	Background string `json:"background,omitempty"`
	Text       string `json:"text,omitempty"`
	Card       string `json:"card,omitempty"`
	Border     string `json:"border,omitempty"`
	Heading    string `json:"heading,omitempty"`
	Title      string `json:"title,omitempty"`
}

type BrandPageCampaign struct {
	Direction      *BrandHeroDirection `json:"direction,omitempty"`
	Logo           *BrandLogoStyle     `json:"logo,omitempty"`
	DesktopMediaID *int64              `json:"desktop_media_id,omitempty"`
	MobileMediaID  *int64              `json:"mobile_media_id,omitempty"`
	DesktopCrop    *BrandPageCrop      `json:"desktop_crop,omitempty"`
	MobileCrop     *BrandPageCrop      `json:"mobile_crop,omitempty"`
	Overlay        *int                `json:"overlay,omitempty"`
	Heading        string              `json:"heading"`
	Title          string              `json:"title,omitempty"`
	Horizontal     string              `json:"horizontal,omitempty"`
	Vertical       string              `json:"vertical,omitempty"`
}

var identityColor = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

func validIdentityColors(mode, background, text string) bool {
	switch mode {
	case "custom":
		return identityColor.MatchString(background) && identityColor.MatchString(text)
	case "standard", "inherit":
		return background == "" && text == ""
	}
	return false
}

func (h BrandPageHeader) valid() bool {
	return h.Logo.valid() && validIdentityColors(h.Mode, h.Background, h.Text) &&
		(h.Border == "" || h.Mode == "custom" && (h.Border == "none" || identityColor.MatchString(h.Border)))
}

func identityTitle(heading, title string) bool {
	if heading == "custom" {
		return strings.TrimSpace(title) != "" && pageText(title, 100)
	}
	return title == ""
}

func (c BrandPageCatalog) valid() bool {
	return validIdentityColors(c.Mode, c.Background, c.Text) &&
		(c.Card == "" || c.Card == "transparent" || identityColor.MatchString(c.Card)) &&
		pagePreset(c.Border, "", "show", "none") &&
		pagePreset(c.Heading, "", "standard", "custom", "hidden") && identityTitle(c.Heading, c.Title)
}

func validCampaignMediaID(id *int64) bool {
	return id != nil && *id > 0 && *id <= MaxBrandPageRevision
}

func (b BrandPageBlock) validCampaign() bool {
	c, content := b.Campaign, b.Content
	if c == nil || !c.Logo.valid() || (c.Logo != nil && c.Heading != "logo") || b.Composition != nil || content.Source != "campaign" || len(content.Images) != 0 ||
		content.Title != "" || content.Text != "" || content.Align != "" || content.Gap != "" || content.Columns != "" ||
		!pagePreset(content.Size, "", "compact", "medium", "large", "viewport") ||
		!pagePreset(c.Heading, "brand", "logo", "custom", "hidden") || !identityTitle(c.Heading, c.Title) ||
		!pagePreset(c.Horizontal, "", "start", "center", "end") || !pagePreset(c.Vertical, "", "top", "center", "bottom") ||
		(c.Heading == "hidden" && (c.Direction == nil || c.Direction.CTA == "") && (c.Horizontal != "" || c.Vertical != "")) {
		return false
	}
	switch b.Layout {
	case "typographic":
		return c.DesktopMediaID == nil && c.MobileMediaID == nil && c.DesktopCrop == nil && c.MobileCrop == nil && c.Overlay == nil
	case "full-width", "split-left", "split-right":
		return validCampaignMediaID(c.DesktopMediaID) &&
			(c.MobileMediaID == nil || validCampaignMediaID(c.MobileMediaID)) &&
			c.DesktopCrop.valid() && c.MobileCrop.valid() &&
			(c.Overlay == nil || *c.Overlay >= 0 && *c.Overlay <= 80)
	}
	return false
}
