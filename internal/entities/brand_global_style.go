package entities

// Palette and typography retain their existing fields. Only additional tokens
// live here. A missing token preserves the component's default.
type BrandGlobalStyle struct {
	Spacing string `json:"spacing,omitempty"`
	Button  string `json:"button,omitempty"`
}

type BrandBlockStyle struct {
	// Desktop spacing uses BrandComposition.Spacing.
	Button string            `json:"button,omitempty"`
	Mobile *BrandGlobalStyle `json:"mobile,omitempty"`
}

func (s BrandGlobalStyle) valid() bool {
	return pagePreset(s.Spacing, "", "compact", "default", "spacious") &&
		pagePreset(s.Button, "", "filled", "outline", "soft")
}

func (s BrandBlockStyle) validFor(block BrandPageBlockType) bool {
	buttons := block == BrandPageProducts || block == BrandPageHorizontal
	return pagePreset(s.Button, "", "filled", "outline", "soft") && (s.Button == "" || buttons) &&
		(s.Mobile == nil || s.Mobile.valid() && (s.Mobile.Button == "" || buttons) &&
			(s.Mobile.Spacing == "" || block != BrandPageHero))
}
