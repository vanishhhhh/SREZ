package handler

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"github.com/makiuchi-d/gozxing"
	"github.com/makiuchi-d/gozxing/qrcode"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"testing"
)

func TestQRPrint(t *testing.T) {
	const url = "https://srez.remz.biz/q/abcdef0123456789abcdef0123456789"
	body, err := qrImage(url, "png")
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(body))
	if err != nil || img.Bounds() != image.Rect(0, 0, 2048, 2048) {
		t.Fatal("PNG", err)
	}
	verifyQR(t, img, url)
	svg, err := qrImage(url, "svg")
	if err != nil || bytes.Contains(svg, []byte("script")) {
		t.Fatal("SVG", err)
	}
	var doc struct {
		ViewBox string `xml:"viewBox,attr"`
		Rects   []struct {
			X int `xml:"x,attr"`
			Y int `xml:"y,attr"`
		} `xml:"rect"`
	}
	if err = xml.Unmarshal(svg, &doc); err != nil {
		t.Fatal(err)
	}
	var size, height int
	if _, err = fmt.Sscanf(doc.ViewBox, "0 0 %d %d", &size, &height); err != nil || size != height || size < 29 || size > 185 {
		t.Fatal("viewBox")
	}
	raster := image.NewGray(image.Rect(0, 0, size*10, size*10))
	draw.Draw(raster, raster.Bounds(), image.White, image.Point{}, draw.Src)
	for _, r := range doc.Rects[1:] {
		if r.X < 4 || r.Y < 4 || r.X >= size-4 || r.Y >= size-4 {
			t.Fatal("quiet zone")
		}
		draw.Draw(raster, image.Rect(r.X*10, r.Y*10, r.X*10+10, r.Y*10+10), image.NewUniform(color.Black), image.Point{}, draw.Src)
	}
	verifyQR(t, raster, url)
}
func verifyQR(t *testing.T, img image.Image, url string) {
	t.Helper()
	bitmap, err := gozxing.NewBinaryBitmapFromImage(img)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := qrcode.NewQRCodeReader().Decode(bitmap, nil)
	if err != nil || decoded.GetText() != url {
		t.Fatal("decode", err, decoded)
	}
	t.Log("decoded", decoded.GetText())
}
