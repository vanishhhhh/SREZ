package usecase

import (
	"bytes"
	"errors"
	"os"
	"testing"
)

func TestBrandVideoFormat(t *testing.T) {
	clip, err := os.ReadFile("testdata/clip.webm")
	if err != nil {
		t.Fatal(err)
	}
	if !validBrandVideo(clip) {
		t.Fatal("valid VP9 clip rejected")
	}
	for i := range clip {
		if validBrandVideo(clip[:i]) {
			t.Fatalf("truncated at %d", i)
		}
	}
	for _, pair := range [][2]string{{"webm", "fake"}, {"V_VP9", "V_VP8"}, {"\x82\x49\x83\x42", "\x82\x49\x83\x00"}, {"\x81\x00\x00\x80", "\x81\x00\x00\x86"}} {
		if validBrandVideo(bytes.Replace(clip, []byte(pair[0]), []byte(pair[1]), 1)) {
			t.Errorf("accepted altered %q", pair[0])
		}
	}
	if validBrandVideo(append(clip, 0)) || validBrandVideo([]byte("not a movie")) {
		t.Fatal("invalid container")
	}
	if _, _, err := NormalizeImage(clip, brandVideoMIME); !errors.Is(err, ErrMediaFormat) {
		t.Fatal(err)
	}
}

func TestBrandVideoRequest(t *testing.T) {
	r := MediaRequest{Purpose: BrandVideoPurpose, BrandID: 3, ContentType: brandVideoMIME, SizeBytes: MaxMediaBytes}
	if _, err := r.target(1); err != nil {
		t.Fatal(err)
	}
	r.SizeBytes++
	if _, err := r.target(1); !errors.Is(err, ErrMediaTooLarge) {
		t.Fatal(err)
	}
	r.SizeBytes = 100
	for _, mime := range []string{"video/mp4", "video/quicktime", "image/png", "application/octet-stream"} {
		r.ContentType = mime
		if _, err := r.target(1); !errors.Is(err, ErrVideoFormat) {
			t.Fatalf("%s: %v", mime, err)
		}
	}
	r.ContentType = brandVideoMIME
	r.Purpose = EditorialMediaPurpose
	if _, err := r.target(1); !errors.Is(err, ErrMediaFormat) {
		t.Fatal(err)
	}
	r.ContentType = "image/png"
	if _, err := r.target(1); err != nil {
		t.Fatal(err)
	}
}

func FuzzBrandVideo(f *testing.F) {
	clip, err := os.ReadFile("testdata/clip.webm")
	if err != nil {
		f.Fatal(err)
	}
	f.Add(clip)
	f.Add([]byte{0x1a, 0x45, 0xdf, 0xa3, 0xff})
	f.Fuzz(func(t *testing.T, data []byte) { validBrandVideo(data) })
}
