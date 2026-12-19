package entities

import (
	"encoding/json"
	"testing"
)

func TestPhoneLayoutSnapshots(t *testing.T) {
	p := DefaultBrandPage(BrandAppearance{})
	if p.ValidatePublish() != nil {
		t.Fatal("legacy page")
	}
	for _, ids := range [][]string{nil, {"products", "products"}, {"absent"}} {
		p.PhoneLayout = &BrandPhoneLayout{Mode: "shared", BlockIDs: ids}
		if p.Validate() == nil {
			t.Fatalf("invalid references %v", ids)
		}
	}
	layout := &BrandPhoneLayout{Mode: "separate", BlockIDs: []string{}}
	p.PhoneLayout = layout
	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	var saved BrandPageConfig
	if err = json.Unmarshal(raw, &saved); err != nil || saved.Validate() != nil || saved.ValidatePublish() == nil {
		t.Fatal("empty draft must round-trip without becoming publishable", err)
	}
	layout.BlockIDs = []string{"products", "hero"}
	if p.ValidatePublish() == nil {
		t.Fatal("V1 requires story")
	}
	layout.Mode = "shared"
	if p.ValidatePublish() != nil || p.PublicView().PhoneLayout != nil || len(p.PhoneLayout.BlockIDs) != 2 {
		t.Fatal("dormant structure must remain private and reusable")
	}
	layout.Mode = "separate"
	p.SchemaVersion = 3
	if err = p.ValidatePublish(); err != nil {
		t.Fatal(err)
	}
	layout.BlockIDs = []string{"hero", "story"}
	if p.ValidatePublish() == nil {
		t.Fatal("missing products")
	}
	p.SchemaVersion = 4
	p.Blocks = p.Blocks[1:]
	layout.BlockIDs = []string{"products"}
	if err = p.ValidatePublish(); err != nil {
		t.Fatal(err)
	}
	layout.Mode = "unknown"
	if p.Validate() == nil {
		t.Fatal("unknown mode")
	}
}
