package entities

import "encoding/json"

// LocalSurface is absent for inheritance. Explicit standard suppresses inherited glass.
type LocalSurface string

func (s LocalSurface) valid() bool {
	return s == "" || s == "standard" || s == "liquid-glass"
}

func (s *LocalSurface) UnmarshalJSON(data []byte) error {
	var raw string
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	value := LocalSurface(raw)
	if value == "" || !value.valid() {
		return invalid("page.surface")
	}
	*s = value
	return nil
}

func (p BrandPageConfig) HasLocalSurfaces() bool {
	if p.HeaderSurface != "" {
		return true
	}
	for _, b := range p.Blocks {
		if b.Surface != "" || (b.Look != nil && b.Look.PhotoSurface != "") {
			return true
		}
		for _, img := range b.Content.Images {
			if img.Surface != "" {
				return true
			}
		}
		if c := b.Custom; c != nil {
			if c.PhotoSurface != "" {
				return true
			}
			for _, slot := range c.Slots {
				if slot.PhotoSurface != "" {
					return true
				}
			}
		}
	}
	return false
}
