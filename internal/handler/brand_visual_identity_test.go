package handler

import "testing"

func TestVisualIdentityJSONUsesCanonicalFields(t *testing.T) {
	body := func(fields string) []byte {
		return []byte(`{"config":{"blocks":[{"campaign":{` + fields + `}}]}}`)
	}
	if err := checkBrandPageJSON(body(`"desktop_media_id":7,"mobile_media_id":8,"overlay":0`), &struct {
		Config brandPageSaveConfig `json:"config"`
	}{}); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{
		`"mobile_media_id":8,"mobile_media_id":9`,
		`"Mobile_Media_ID":8`,
		`"desktop_crop":{"x":0,"x":1,"y":1}`,
		`"source_url":"/test"`,
	} {
		if err := checkBrandPageJSON(body(invalid), &struct {
			Config brandPageSaveConfig `json:"config"`
		}{}); err == nil {
			t.Fatal("non-canonical campaign fields accepted")
		}
	}
}
