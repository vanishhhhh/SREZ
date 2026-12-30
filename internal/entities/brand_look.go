package entities

const BrandPageLook BrandPageBlockType = "shop-look"

type BrandLook struct {
	PhotoSurface LocalSurface `json:"photo_surface,omitempty"`
	Photo        *int64       `json:"photo,omitempty"`
	Ratio        string       `json:"ratio"`
	Align        string       `json:"align"`
	Pins         []LookPin    `json:"pins"`
}

type LookPin struct {
	ProductID int64    `json:"product_id"`
	X         *float64 `json:"x"`
	Y         *float64 `json:"y"`
}

func (l *BrandLook) ProductIDs() []int64 {
	ids := make([]int64, len(l.Pins))
	for i, pin := range l.Pins {
		ids[i] = pin.ProductID
	}
	return ids
}

func (l *BrandLook) valid() bool {
	if l == nil || !l.PhotoSurface.valid() || !sectionID(l.Photo) || !pagePreset(l.Ratio, "4:5", "1:1", "3:2") || !pagePreset(l.Align, "top", "center", "bottom") || l.Pins == nil || !ValidSelectionIDs(l.ProductIDs()) {
		return false
	}
	for _, pin := range l.Pins {
		if !(&BrandPageCrop{X: pin.X, Y: pin.Y}).valid() {
			return false
		}
	}
	return true
}
