package entities

type BrandLogoStyle struct {
	Shape      string `json:"shape,omitempty"`
	Size       string `json:"size,omitempty"`
	Padding    string `json:"padding,omitempty"`
	Align      string `json:"align,omitempty"`
	Background string `json:"background,omitempty"`
	Border     string `json:"border,omitempty"`
}

func (s *BrandLogoStyle) valid() bool {
	return s == nil || pagePreset(s.Shape, "", "native", "square", "circle", "wide", "tall") &&
		pagePreset(s.Size, "", "small", "medium", "large") &&
		pagePreset(s.Padding, "", "none", "small", "medium") &&
		pagePreset(s.Align, "", "start", "center", "end") &&
		(pagePreset(s.Background, "", "transparent") || identityColor.MatchString(s.Background)) &&
		(pagePreset(s.Border, "", "none", "auto") || identityColor.MatchString(s.Border))
}

type BrandTypography struct {
	Preset      string `json:"preset"`
	HeadingFont string `json:"heading_font,omitempty"`
	BodyFont    string `json:"body_font,omitempty"`
	Size        string `json:"size,omitempty"`
	Weight      string `json:"weight,omitempty"`
	Tracking    string `json:"tracking,omitempty"`
	Align       string `json:"align,omitempty"`
}

func (t *BrandTypography) valid() bool {
	return t == nil || pagePreset(t.Preset, "srez", "classic", "modern", "architectural", "editorial", "mono") &&
		pagePreset(t.HeadingFont, "", "srez", "serif", "sans", "mono") &&
		pagePreset(t.BodyFont, "", "srez", "serif", "sans", "mono") &&
		pagePreset(t.Size, "", "small", "medium", "large") &&
		pagePreset(t.Weight, "", "regular", "medium", "bold") &&
		pagePreset(t.Tracking, "", "tight", "normal", "wide") &&
		pagePreset(t.Align, "", "start", "center", "end")
}

type BrandPhotoGrid struct {
	Columns string `json:"columns,omitempty"`
	Mirror  bool   `json:"mirror,omitempty"`
	Align   string `json:"align,omitempty"`
	Offset  string `json:"offset,omitempty"`
}

func (g *BrandPhotoGrid) valid(layout BrandPageLayout) bool {
	two := layout == "diptych" || layout == "unequal"
	columns := two || layout == "feature" || layout == "asymmetric" || layout == "wide-top"
	return (columns || layout == "staggered") &&
		(pagePreset(g.Columns, "", "50-50", "55-45", "60-40", "65-35", "70-30") && (g.Columns == "" || columns)) &&
		(!g.Mirror || columns) &&
		(pagePreset(g.Align, "", "top", "center", "bottom") && (g.Align == "" || two || layout == "staggered")) &&
		(pagePreset(g.Offset, "", "first", "second") && (g.Offset == "" || two))
}

type BrandSectionStyle struct {
	Mode       string `json:"mode"`
	Background string `json:"background,omitempty"`
	Text       string `json:"text,omitempty"`
	Width      string `json:"width,omitempty"`
	Gutter     string `json:"gutter,omitempty"`
}

func (s *BrandSectionStyle) valid() bool {
	return pagePreset(s.Mode, "inherit", "custom") && validIdentityColors(s.Mode, s.Background, s.Text) &&
		pagePreset(s.Width, "", "contained", "full") && pagePreset(s.Gutter, "", "flush", "standard", "wide")
}
