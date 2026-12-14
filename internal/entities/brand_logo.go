package entities

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// Image mode uses the existing profile logo and its established media ACLs.
type BrandLogoIdentity struct {
	Mode  string          `json:"mode"`
	Text  *BrandLogoText  `json:"text,omitempty"`
	Frame *BrandLogoStyle `json:"frame,omitempty"`
}

type BrandLogoText struct {
	Value    string `json:"value,omitempty"`
	Font     string `json:"font,omitempty"`
	Size     string `json:"size,omitempty"`
	Weight   string `json:"weight,omitempty"`
	Tracking string `json:"tracking,omitempty"`
	Case     string `json:"case,omitempty"`
	Color    string `json:"color,omitempty"`
	Align    string `json:"align,omitempty"`
}

func (l BrandLogoIdentity) valid() bool {
	if !pagePreset(l.Mode, "image", "text") || !l.Frame.valid() {
		return false
	}
	t := l.Text
	return t == nil || utf8.RuneCountInString(t.Value) <= 80 && strings.IndexFunc(t.Value, unicode.IsControl) < 0 &&
		pagePreset(t.Font, "", "srez", "serif", "sans", "mono") &&
		pagePreset(t.Size, "", "small", "medium", "large") &&
		pagePreset(t.Weight, "", "regular", "medium", "bold") &&
		pagePreset(t.Tracking, "", "tight", "normal", "wide") &&
		pagePreset(t.Case, "", "original", "upper", "lower") &&
		(t.Color == "" || identityColor.MatchString(t.Color)) &&
		pagePreset(t.Align, "", "start", "center", "end")
}
