package entities

import (
	"strings"
	"unicode"
)

type BrandHeroDirection struct {
	Desktop *BrandHeroTreatment `json:"desktop,omitempty"`
	Mobile  *BrandHeroTreatment `json:"mobile,omitempty"`
	CTA     string              `json:"cta,omitempty"`
}

type BrandHeroTreatment struct {
	Horizontal string `json:"horizontal,omitempty"`
	Vertical   string `json:"vertical,omitempty"`
	Align      string `json:"align,omitempty"`
	Font       string `json:"font,omitempty"`
	Size       string `json:"size,omitempty"`
	Weight     string `json:"weight,omitempty"`
	Tracking   string `json:"tracking,omitempty"`
	Overlay    *int   `json:"overlay,omitempty"`
	Color      string `json:"overlay_color,omitempty"`
	CTAAlign   string `json:"cta_align,omitempty"`
	Button     string `json:"button,omitempty"`
}

func (d *BrandHeroDirection) valid(layout BrandPageLayout) bool {
	return d == nil || (d.CTA == "" || strings.TrimSpace(d.CTA) != "" &&
		pageText(d.CTA, 48) && strings.IndexFunc(d.CTA, unicode.IsControl) < 0) &&
		d.Desktop.valid(layout, false) && d.Mobile.valid(layout, true)
}

func (t *BrandHeroTreatment) valid(layout BrandPageLayout, mobile bool) bool {
	return t == nil || (mobile || t.Horizontal == "" && t.Vertical == "" && t.Overlay == nil) &&
		pagePreset(t.Horizontal, "", "start", "center", "end") &&
		pagePreset(t.Vertical, "", "top", "center", "bottom") &&
		pagePreset(t.Align, "", "start", "center", "end") &&
		pagePreset(t.Font, "", "srez", "serif", "sans", "mono") &&
		pagePreset(t.Size, "", "small", "medium", "large") &&
		pagePreset(t.Weight, "", "regular", "medium", "bold") &&
		pagePreset(t.Tracking, "", "tight", "normal", "wide") &&
		pagePreset(t.CTAAlign, "", "start", "center", "end") &&
		pagePreset(t.Button, "", "filled", "outline", "soft") &&
		(t.Overlay == nil || *t.Overlay >= 0 && *t.Overlay <= 80) &&
		(t.Color == "" || identityColor.MatchString(t.Color)) &&
		(layout != "typographic" || t.Color == "" && t.Overlay == nil)
}
