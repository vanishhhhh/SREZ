package handler

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"

	qr "github.com/yeqown/go-qrcode/v2"
)

type qrWriter struct {
	bytes.Buffer
	svg bool
}

func (w *qrWriter) Close() error { return nil }
func qrImage(url, format string) ([]byte, error) {
	code, err := qr.New(url)
	if err != nil {
		return nil, err
	}
	w := &qrWriter{svg: format == "svg"}
	err = code.Save(w)
	return w.Bytes(), err
}
func (w *qrWriter) Write(m qr.Matrix) error {
	const size = 2048
	n := m.Width() + 8
	step := size / n
	start := (size - step*m.Width()) / 2
	var img *image.Gray
	if w.svg {
		fmt.Fprintf(&w.Buffer, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="2048" height="2048" shape-rendering="crispEdges"><rect width="100%%" height="100%%" fill="white"/>`, n, n)
	} else {
		img = image.NewGray(image.Rect(0, 0, size, size))
		draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
	}
	for y, row := range m.Bitmap() {
		for x, set := range row {
			if !set {
				continue
			}
			if w.svg {
				fmt.Fprintf(&w.Buffer, `<rect x="%d" y="%d" width="1" height="1"/>`, x+4, y+4)
				continue
			}
			left, top := start+x*step, start+y*step
			draw.Draw(img, image.Rect(left, top, left+step, top+step), image.NewUniform(color.Black), image.Point{}, draw.Src)
		}
	}
	if w.svg {
		w.WriteString("</svg>")
		return nil
	}
	return png.Encode(&w.Buffer, img)
}
