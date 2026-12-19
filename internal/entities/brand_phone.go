package entities

// Phone layouts only reference canonical blocks. An empty list is a valid draft.
type BrandPhoneLayout struct {
	Mode     string   `json:"mode"`
	BlockIDs []string `json:"block_ids"`
}

func (l *BrandPhoneLayout) valid(ids map[string]bool) bool {
	if l == nil {
		return true
	}
	if (l.Mode != "shared" && l.Mode != "separate") || l.BlockIDs == nil || len(l.BlockIDs) > len(ids) {
		return false
	}
	seen := make(map[string]bool, len(l.BlockIDs))
	for _, id := range l.BlockIDs {
		if !ids[id] || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

// Validate both rendered layouts against the same schema rules at publication.
func (p BrandPageConfig) ValidatePublish() error {
	if err := p.Validate(); err != nil {
		return err
	}
	layout := p.PhoneLayout
	if layout == nil || layout.Mode != "separate" {
		return nil
	}
	byID := make(map[string]BrandPageBlock, len(p.Blocks))
	for _, b := range p.Blocks {
		byID[b.ID] = b
	}
	p.PhoneLayout = nil
	p.Blocks = make([]BrandPageBlock, 0, len(layout.BlockIDs))
	for _, id := range layout.BlockIDs {
		p.Blocks = append(p.Blocks, byID[id])
	}
	return p.Validate()
}
