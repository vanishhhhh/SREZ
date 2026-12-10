package fileimport

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"io"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
)

const (
	MaxFileBytes = 2 << 20
	MaxRows      = 2500
	MaxColumns   = 64
	MaxCellBytes = 16 << 10
	MaxSheets    = 16
	MaxCells     = 40000
	MaxProducts  = 500
	sampleRows   = 12
)

var (
	ErrFormat  = errors.New("invalid or unsupported file format")
	ErrLimit   = errors.New("file import limit exceeded")
	ErrOptions = errors.New("invalid file import settings")
)

type Options struct {
	Sheet     int            `json:"sheet"`
	Encoding  string         `json:"encoding"`
	Delimiter string         `json:"delimiter"`
	Header    int            `json:"header"`
	Grouping  string         `json:"grouping"`
	Mapping   map[string]int `json:"mapping"`
}

type Cell struct {
	Text    string `json:"text"`
	Formula bool   `json:"formula,omitempty"`
	Invalid bool   `json:"invalid,omitempty"`
}

type Row struct {
	Number int    `json:"number"`
	Cells  []Cell `json:"cells"`
}

type Document struct {
	Sheets    []string `json:"sheets,omitempty"`
	Encoding  string   `json:"encoding,omitempty"`
	Delimiter string   `json:"delimiter,omitempty"`
	Rows      []Row    `json:"rows"`
}

type Structure struct {
	Sheets          []string       `json:"sheets,omitempty"`
	Encoding        string         `json:"encoding,omitempty"`
	Delimiter       string         `json:"delimiter,omitempty"`
	Rows            []Row          `json:"rows"`
	Headers         []Cell         `json:"headers,omitempty"`
	Suggestions     map[string]int `json:"suggestions"`
	SuggestedHeader int            `json:"suggested_header,omitempty"`
}

func (d Document) Structure(header int) Structure {
	rows := d.Rows
	if len(rows) > sampleRows {
		rows = rows[:sampleRows]
	}
	result := Structure{Sheets: d.Sheets, Encoding: d.Encoding, Delimiter: d.Delimiter, Rows: make([]Row, 0, len(rows)), Suggestions: map[string]int{}}
	best := -1
	for _, row := range rows {
		result.Rows = append(result.Rows, Row{Number: row.Number, Cells: sampleCells(row.Cells)})
		if matches := len(suggestMapping(row.Cells)); matches > best {
			best = matches
			result.SuggestedHeader = row.Number
		}
	}
	if cells := d.headerCells(header); len(cells) > 0 {
		result.Headers = sampleCells(cells)
		result.Suggestions = suggestMapping(cells)
	}
	return result
}

func (d Document) headerCells(header int) []Cell {
	for _, row := range d.Rows {
		if row.Number == header {
			return row.Cells
		}
	}
	return nil
}

func sampleCells(cells []Cell) []Cell {
	out := make([]Cell, len(cells))
	for i, cell := range cells {
		length := len(cell.Text)
		if length > 320 {
			length = 320
			for !utf8.RuneStart(cell.Text[length]) {
				length--
			}
			cell.Text = cell.Text[:length] + "…"
		}
		out[i] = cell
	}
	return out
}

func Read(ctx context.Context, data []byte, format string, options Options) (Document, error) {
	if len(data) == 0 {
		return Document{}, ErrFormat
	}
	if len(data) > MaxFileBytes {
		return Document{}, ErrLimit
	}
	switch format {
	case "csv":
		return readCSV(ctx, data, options)
	case "xlsx":
		return readXLSX(ctx, data, options.Sheet)
	default:
		return Document{}, ErrFormat
	}
}

func csvFields(data string, delimiter rune) *csv.Reader {
	reader := csv.NewReader(strings.NewReader(data))
	reader.Comma = delimiter
	reader.FieldsPerRecord = -1
	return reader
}

func checkCSVWidth(ctx context.Context, data string, delimiter rune) error {
	columns, quoted := 1, false
	for index := 0; index < len(data); index++ {
		if index%4096 == 0 {
			if err := ctx.Err(); err != nil {
				return err
			}
		}
		switch data[index] {
		case '"':
			quoted = !quoted
		case '\n':
			if !quoted {
				columns = 1
			}
		case byte(delimiter):
			if !quoted {
				columns++
				if columns > MaxColumns {
					return ErrLimit
				}
			}
		}
	}
	return nil
}

func detectDelimiter(ctx context.Context, data string) rune {
	best, bestScore := ',', 0
	var limited rune
	for _, delimiter := range []rune{',', ';'} {
		if checkCSVWidth(ctx, data, delimiter) != nil {
			if limited == 0 {
				limited = delimiter
			}
			continue
		}
		reader := csvFields(data, delimiter)
		scores := make(map[int]int)
		for range 12 {
			values, err := reader.Read()
			if err != nil {
				break
			}
			if len(values) > 1 {
				scores[len(values)]++
			}
		}
		for width, count := range scores {
			score := count*MaxColumns + min(width, MaxColumns)
			if score > bestScore {
				best, bestScore = delimiter, score
			}
		}
	}
	if bestScore == 0 && limited != 0 {
		return limited
	}
	return best
}

func readCSV(ctx context.Context, data []byte, options Options) (Document, error) {
	bom := []byte{0xef, 0xbb, 0xbf}
	if bytes.HasPrefix(data, bom) && options.Encoding == "windows-1251" {
		return Document{}, ErrFormat
	}
	data = bytes.TrimPrefix(data, bom)
	if options.Sheet != 0 || bytes.HasPrefix(data, []byte("PK\x03\x04")) {
		return Document{}, ErrFormat
	}
	encoding := options.Encoding
	if encoding == "" || encoding == "auto" {
		encoding = "utf-8"
		if !utf8.Valid(data) {
			encoding = "windows-1251"
		}
	}
	switch encoding {
	case "utf-8":
		if !utf8.Valid(data) {
			return Document{}, ErrFormat
		}
	case "windows-1251":
		var err error
		data, err = charmap.Windows1251.NewDecoder().Bytes(data)
		if err != nil {
			return Document{}, ErrFormat
		}
	default:
		return Document{}, ErrOptions
	}
	source := string(data)
	if strings.IndexFunc(source, func(r rune) bool {
		return r == unicode.ReplacementChar || unicode.IsControl(r) && r != '\t' && r != '\r' && r != '\n'
	}) >= 0 {
		return Document{}, ErrFormat
	}
	delimiter := ','
	switch options.Delimiter {
	case "", "auto":
		delimiter = detectDelimiter(ctx, source)
	case ",":
	case ";":
		delimiter = ';'
	default:
		return Document{}, ErrOptions
	}
	if err := checkCSVWidth(ctx, source, delimiter); err != nil {
		return Document{}, err
	}
	reader := csvFields(source, delimiter)
	result := Document{Encoding: encoding, Delimiter: string(delimiter), Rows: []Row{}}
	cells := 0
	for {
		if err := ctx.Err(); err != nil {
			return Document{}, err
		}
		values, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return Document{}, ErrFormat
		}
		line, _ := reader.FieldPos(0)
		cells += len(values)
		if len(result.Rows) >= MaxRows || len(values) > MaxColumns || cells > MaxCells {
			return Document{}, ErrLimit
		}
		row := Row{Number: line, Cells: make([]Cell, len(values))}
		for i, value := range values {
			if len(value) > MaxCellBytes {
				return Document{}, ErrLimit
			}
			row.Cells[i].Text = value
		}
		result.Rows = append(result.Rows, row)
	}
	if len(result.Rows) == 0 {
		return Document{}, ErrFormat
	}
	return result, nil
}
