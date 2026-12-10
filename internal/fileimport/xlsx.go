package fileimport

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"io"
	"path"
	"strconv"
	"strings"
)

const (
	maxZIPEntries     = 250
	maxExpandedBytes  = 16 << 20
	maxXMLBytes       = 6 << 20
	spreadsheet       = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
	strictSpreadsheet = "http://purl.oclc.org/ooxml/spreadsheetml/main"
	relation          = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
	strictRelation    = "http://purl.oclc.org/ooxml/officeDocument/relationships/"
	workbookType      = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
)

type xmlPartReader struct {
	ctx   context.Context
	parts map[string]*zip.File
}

type rel struct {
	ID     string `xml:"Id,attr"`
	Type   string `xml:"Type,attr"`
	Target string `xml:"Target,attr"`
	Mode   string `xml:"TargetMode,attr"`
}

func (r rel) is(kind string) bool { return r.Type == relation+kind || r.Type == strictRelation+kind }

func safePart(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.HasPrefix(name, "../") &&
		!strings.HasPrefix(name, "/") && path.Clean(name) == name && !strings.ContainsAny(name, "\\:%?#\x00")
}

func relTarget(base, target string) (string, error) {
	rooted := strings.HasPrefix(target, "/")
	target = strings.TrimPrefix(target, "/")
	if !safePart(target) {
		return "", ErrFormat
	}
	if rooted {
		return target, nil
	}
	return path.Join(base, target), nil
}

func relPath(part string) string {
	return path.Join(path.Dir(part), "_rels", path.Base(part)+".rels")
}

func (r xmlPartReader) part(name string, target any) error {
	file, ok := r.parts[name]
	if !ok {
		return ErrFormat
	}
	if file.UncompressedSize64 > maxXMLBytes {
		return ErrLimit
	}
	input, err := file.Open()
	if err != nil {
		return ErrFormat
	}
	defer input.Close()
	data, err := io.ReadAll(io.LimitReader(input, maxXMLBytes+1))
	if len(data) > maxXMLBytes {
		return ErrLimit
	}
	if err != nil {
		return ErrFormat
	}
	d := xml.NewDecoder(bytes.NewReader(data))
	depth, roots, tokens := 0, 0, 0
	for {
		if tokens%128 == 0 {
			if err := r.ctx.Err(); err != nil {
				return err
			}
		}
		t, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return ErrFormat
		}
		tokens++
		if tokens > 400000 {
			return ErrLimit
		}
		switch t := t.(type) {
		case xml.Directive:
			return ErrFormat
		case xml.StartElement:
			if depth == 0 {
				roots++
			}
			depth++
			if depth > 32 || len(t.Attr) > 64 {
				return ErrLimit
			}
		case xml.EndElement:
			depth--
		case xml.CharData:
			if len(t) > MaxCellBytes {
				return ErrLimit
			}
			if depth == 0 && len(bytes.TrimSpace(t)) != 0 {
				return ErrFormat
			}
		}
	}
	if roots != 1 || xml.Unmarshal(data, target) != nil {
		return ErrFormat
	}
	return nil
}

func readXLSX(ctx context.Context, data []byte, sheetIndex int) (Document, error) {
	if !bytes.HasPrefix(data, []byte("PK\x03\x04")) {
		return Document{}, ErrFormat
	}
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return Document{}, ErrFormat
	}
	if len(archive.File) > maxZIPEntries {
		return Document{}, ErrLimit
	}
	r := xmlPartReader{ctx: ctx, parts: make(map[string]*zip.File, len(archive.File))}
	var size uint64
	for _, file := range archive.File {
		name := strings.TrimSuffix(file.Name, "/")
		lower := strings.ToLower(name)
		if !safePart(name) || file.Flags&1 != 0 || strings.Contains(lower, "vbaproject") || strings.HasPrefix(lower, "xl/externallinks/") {
			return Document{}, ErrFormat
		}
		if file.UncompressedSize64 > maxExpandedBytes-size {
			return Document{}, ErrLimit
		}
		size += file.UncompressedSize64
		if _, ok := r.parts[name]; ok {
			return Document{}, ErrFormat
		}
		r.parts[name] = file
	}
	rels := make(map[string][]rel)
	for name := range r.parts {
		if !strings.HasSuffix(name, ".rels") {
			continue
		}
		var part struct {
			XMLName xml.Name `xml:"Relationships"`
			Items   []rel    `xml:"Relationship"`
		}
		if err := r.part(name, &part); err != nil {
			return Document{}, err
		}
		seen := make(map[string]bool)
		for _, entry := range part.Items {
			if entry.ID == "" || seen[entry.ID] || (entry.Mode != "" && entry.Mode != "Internal") {
				return Document{}, ErrFormat
			}
			seen[entry.ID] = true
		}
		rels[name] = part.Items
	}
	var workbook string
	for _, entry := range rels["_rels/.rels"] {
		if entry.is("officeDocument") {
			if workbook != "" {
				return Document{}, ErrFormat
			}
			workbook, err = relTarget(".", entry.Target)
			if err != nil {
				return Document{}, err
			}
		}
	}
	var types struct {
		XMLName   xml.Name `xml:"Types"`
		Overrides []struct {
			Name string `xml:"PartName,attr"`
			Type string `xml:"ContentType,attr"`
		} `xml:"Override"`
	}
	if err := r.part("[Content_Types].xml", &types); err != nil {
		return Document{}, err
	}
	validWorkbook := false
	for _, item := range types.Overrides {
		kind := strings.ToLower(item.Type)
		if strings.Contains(kind, "macroenabled") || strings.Contains(kind, "vbaproject") || strings.Contains(kind, "externallink") {
			return Document{}, ErrFormat
		}
		if item.Name == "/"+workbook && item.Type == workbookType && workbook != "" {
			validWorkbook = true
		}
	}
	if !validWorkbook {
		return Document{}, ErrFormat
	}
	return readWorkbook(r, workbook, rels[relPath(workbook)], sheetIndex)
}

type richText struct {
	Text string   `xml:"t"`
	Runs []string `xml:"r>t"`
}

func (t richText) value() string {
	if len(t.Runs) == 0 {
		return t.Text
	}
	return strings.Join(t.Runs, "")
}

func readWorkbook(r xmlPartReader, name string, relations []rel, sheetIndex int) (Document, error) {
	var book struct {
		XMLName xml.Name `xml:"workbook"`
		Sheets  []struct {
			Name string `xml:"name,attr"`
			ID   string `xml:"id,attr"`
		} `xml:"sheets>sheet"`
	}
	if err := r.part(name, &book); err != nil {
		return Document{}, err
	}
	if book.XMLName.Space != spreadsheet && book.XMLName.Space != strictSpreadsheet {
		return Document{}, ErrFormat
	}
	if len(book.Sheets) > MaxSheets {
		return Document{}, ErrLimit
	}
	if sheetIndex < 0 || sheetIndex >= len(book.Sheets) {
		return Document{}, ErrOptions
	}
	result := Document{Sheets: make([]string, len(book.Sheets))}
	for i, sheet := range book.Sheets {
		if sheet.Name == "" || len(sheet.Name) > 128 {
			return Document{}, ErrFormat
		}
		result.Sheets[i] = sheet.Name
	}
	var sheetPart string
	var shared []richText
	for _, entry := range relations {
		switch {
		case entry.ID == book.Sheets[sheetIndex].ID && entry.is("worksheet"):
			var err error
			sheetPart, err = relTarget(path.Dir(name), entry.Target)
			if err != nil {
				return Document{}, err
			}
		case entry.is("sharedStrings"):
			if shared != nil {
				return Document{}, ErrFormat
			}
			target, err := relTarget(path.Dir(name), entry.Target)
			if err != nil {
				return Document{}, err
			}
			var table struct {
				XMLName xml.Name   `xml:"sst"`
				Values  []richText `xml:"si"`
			}
			if err := r.part(target, &table); err != nil {
				return Document{}, err
			}
			if len(table.Values) > MaxCells {
				return Document{}, ErrLimit
			}
			shared = table.Values
		}
	}
	var err error
	result.Rows, err = readSheet(r, sheetPart, shared)
	return result, err
}

func cellPosition(ref string) (int, int) {
	i, col := 0, 0
	for i < len(ref) && ref[i] >= 'A' && ref[i] <= 'Z' {
		if i >= 3 {
			return 0, 0
		}
		col = col*26 + int(ref[i]-'A'+1)
		i++
	}
	n, _ := strconv.Atoi(ref[i:])
	return col, n
}

func readSheet(r xmlPartReader, name string, shared []richText) ([]Row, error) {
	var sheet struct {
		XMLName xml.Name `xml:"worksheet"`
		Rows    []struct {
			Number int `xml:"r,attr"`
			Cells  []struct {
				Reference string   `xml:"r,attr"`
				Type      string   `xml:"t,attr"`
				Value     string   `xml:"v"`
				Inline    richText `xml:"is"`
				Formula   *string  `xml:"f"`
			} `xml:"c"`
		} `xml:"sheetData>row"`
	}
	if err := r.part(name, &sheet); err != nil {
		return nil, err
	}
	if len(sheet.Rows) > MaxRows {
		return nil, ErrLimit
	}
	rows := make([]Row, 0, len(sheet.Rows))
	lastRow, cellCount, textBytes := 0, 0, 0
	for _, item := range sheet.Rows {
		if err := r.ctx.Err(); err != nil {
			return nil, err
		}
		n := item.Number
		if n == 0 {
			n = lastRow + 1
		}
		if n <= lastRow {
			return nil, ErrFormat
		}
		if n > 1048576 || len(item.Cells) > MaxColumns {
			return nil, ErrLimit
		}
		lastRow = n
		row := Row{Number: n}
		for _, c := range item.Cells {
			col := len(row.Cells) + 1
			if c.Reference != "" {
				var rn int
				col, rn = cellPosition(c.Reference)
				if rn != n || col <= len(row.Cells) {
					return nil, ErrFormat
				}
			}
			cellCount += col - len(row.Cells)
			if col > MaxColumns || cellCount > MaxCells {
				return nil, ErrLimit
			}
			for len(row.Cells) < col {
				row.Cells = append(row.Cells, Cell{})
			}
			v := Cell{Formula: c.Formula != nil}
			if !v.Formula {
				switch c.Type {
				case "", "n", "str":
					v.Text = c.Value
				case "inlineStr":
					v.Text = c.Inline.value()
				case "s":
					i, err := strconv.Atoi(c.Value)
					if err != nil || i < 0 || i >= len(shared) {
						return nil, ErrFormat
					}
					v.Text = shared[i].value()
				default:
					v.Invalid = true
				}
			}
			textBytes += len(v.Text)
			if len(v.Text) > MaxCellBytes || textBytes > maxExpandedBytes {
				return nil, ErrLimit
			}
			row.Cells[col-1] = v
		}
		if len(row.Cells) != 0 {
			rows = append(rows, row)
		}
	}
	return rows, nil
}
