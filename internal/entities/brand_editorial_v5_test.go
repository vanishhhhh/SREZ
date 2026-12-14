package entities

import "testing"

func TestBrandEditorialV5Presets(t *testing.T) {
	for _, tc := range []struct {
		kind   BrandPageBlockType
		layout BrandPageLayout
		slots  int
	}{
		{BrandPageImageBlock, "fullscreen", 1},
		{BrandPagePhotoText, "alternating", 1},
		{BrandPageGrid, "lookbook", 3},
	} {
		t.Run(string(tc.layout), func(t *testing.T) {
			page := DefaultBrandPage(BrandAppearance{})
			page.Blocks = page.Blocks[1:]
			images := make([]BrandPageImage, tc.slots)
			for i := range images {
				images[i].MediaID = int64(i + 1)
			}
			block := BrandPageBlock{ID: "editorial", Type: tc.kind, Layout: tc.layout, Content: BrandPageContent{Source: "editorial", Images: images}}
			page.Blocks = append(page.Blocks, block)
			page.SchemaVersion = 4
			if page.Validate() == nil {
				t.Fatal("V4 accepted V5 layout")
			}
			page.SchemaVersion = 5
			if err := page.Validate(); err != nil {
				t.Fatal(err)
			}
			page.Blocks[len(page.Blocks)-1].Content.Images = images[:len(images)-1]
			if page.Validate() == nil {
				t.Fatal("accepted missing slot")
			}
			page.Blocks[len(page.Blocks)-1].Content.Images = append(images, BrandPageImage{MediaID: 8})
			if page.Validate() == nil {
				t.Fatal("accepted excess slot")
			}
		})
	}
}
