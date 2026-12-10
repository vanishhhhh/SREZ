package fileimport

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"

	"golang.org/x/text/encoding/charmap"

	"srez/internal/usecase"
)

func planFile(t *testing.T, data []byte, format string, options Options) usecase.ImportPreview {
	t.Helper()
	doc, err := Read(t.Context(), data, format, options)
	if err != nil {
		t.Fatal(err)
	}
	if options.Mapping == nil {
		options.Mapping = doc.Structure(options.Header).Suggestions
	}
	source, err := NewSource(t.Context(), doc, format, "fingerprint", options)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := usecase.PlanImport(t.Context(), source, "")
	if err != nil {
		t.Fatal(err)
	}
	return plan
}

func TestTemplatesAndGroupedVariants(t *testing.T) {
	for _, format := range []string{"csv", "xlsx"} {
		t.Run(format, func(t *testing.T) {
			data, _, err := Template(format)
			if err != nil {
				t.Fatal(err)
			}
			page := planFile(t, data, format, Options{Header: 1, Grouping: "id"})
			if len(page.Items) != 1 {
				t.Fatalf("plan %+v", page)
			}
			item := page.Items[0]
			if item.State != "ready" || item.Price == nil || *item.Price != 399000 ||
				item.Product.Description != "Свободный крой\nПлотный хлопок" ||
				len(item.Product.Variants) != 3 || len(item.Product.FileKeys) != 4 ||
				item.Product.Variants[2].SKU != "T001-W-S" {
				t.Fatalf("product %+v", item)
			}
		})
	}
}

func TestCSVEncodingsMappingAndExactMoney(t *testing.T) {
	raw := "Ассортимент\nИзделие;Расценка;Деньги;Артикул;Расцветка;Размер;Заметки\nКуртка;1299,50;RUB;00042;Синий;M;\"Строка 1\nСтрока \"\"2\"\"\"\nПальто;12.34;RUB;;;;"
	source, err := charmap.Windows1251.NewEncoder().String(raw)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := Read(t.Context(), []byte(source), "csv", Options{})
	if err != nil {
		t.Fatal(err)
	}
	if doc.Encoding != "windows-1251" || doc.Delimiter != ";" || doc.Rows[3].Number != 5 {
		t.Fatalf("detected %+v", doc)
	}
	page := planFile(t, []byte(source), "csv", Options{Header: 2, Grouping: "row",
		Mapping: map[string]int{"name": 0, "price": 1, "currency": 2, "sku": 3, "color": 4, "size": 5, "description": 6}})
	if len(page.Items) != 2 || *page.Items[0].Price != 129950 || *page.Items[1].Price != 1234 ||
		page.Items[0].Product.Variants[0].SKU != "00042" ||
		page.Items[0].Product.Description != "Строка 1\nСтрока \"2\"" {
		t.Fatalf("plan %+v", page)
	}
	doc, err = Read(t.Context(), []byte("\xef\xbb\xbfName,Price,Currency\nCoat,10,RUB"), "csv", Options{Encoding: "utf-8", Delimiter: ","})
	if err != nil || doc.Delimiter != "," || doc.Rows[0].Cells[0].Text != "Name" {
		t.Fatalf("comma: %+v %v", doc, err)
	}
	for value, cents := range map[string]int64{"0": 0, "1.2300": 123, "1e-2": 1, "92233720368547758.07": 9223372036854775807} {
		price := parsePrice(value)
		if price.Minor == nil || *price.Minor != cents {
			t.Errorf("%s: %+v", value, price)
		}
	}
	for _, value := range []string{"-1", "1.234", "1e-30", "92233720368547758.08", "NaN", "1 000", "15,00.10"} {
		if price := parsePrice(value); price.State != "invalid" {
			t.Errorf("accepted %q", value)
		}
	}
}

func TestFileBatchingAndValidation(t *testing.T) {
	var raw strings.Builder
	raw.WriteString("Name,Price,Currency\n")
	for i := range 500 {
		fmt.Fprintf(&raw, "Товар %03d,3990,RUB\n", i+1)
	}
	doc, err := Read(t.Context(), []byte(raw.String()), "csv", Options{})
	if err != nil {
		t.Fatal(err)
	}
	source, err := NewSource(t.Context(), doc, "csv", "file", Options{
		Header: 1, Grouping: "row", Mapping: doc.Structure(1).Suggestions,
	})
	if err != nil {
		t.Fatal(err)
	}
	after := ""
	for i := range 25 {
		page, err := usecase.PlanImport(t.Context(), source, after)
		if err != nil || len(page.Items) != 20 || page.Items[0].Product.SourceRow != 2+20*i {
			t.Fatalf("batch %d: %+v %v", i, page, err)
		}
		after = page.Next
	}
	if after != "" {
		t.Fatalf("last cursor %q", after)
	}

	page := planFile(t, []byte("ID;Name;Price;Currency;Color;Size\np;Товар;10;RUB;Белый;S\np;Товар;11;RUB;Чёрный;S"), "csv", Options{Header: 1, Grouping: "id"})
	item := page.Items[0]
	if item.State != "warning" || !item.NeedsPrice || !hasIssue(item, "price_conflict", "price", 2) {
		t.Fatalf("conflict %+v", item)
	}
	duplicate := planFile(t, []byte("Name;Price;Currency\nТовар;10;RUB\nТовар;10;RUB"), "csv", Options{Header: 1, Grouping: "row"})
	if len(duplicate.Items) != 2 || !hasIssue(duplicate.Items[1], "duplicate_row", "", 3) {
		t.Fatalf("duplicate %+v", duplicate)
	}
	distinct := planFile(t, []byte("ID;Name;Price;Currency\nA;Товар;10;RUB\nB;Товар;10;RUB"), "csv", Options{Header: 1, Grouping: "row"})
	if len(distinct.Items) != 2 || distinct.Items[0].State == "error" || distinct.Items[1].State == "error" {
		t.Fatalf("distinct explicit IDs %+v", distinct)
	}
}

func hasIssue(product usecase.ImportValidationResult, code, field string, row int) bool {
	for _, issue := range product.Issues {
		if issue.Code == code && issue.Field == field && issue.Row == row {
			return true
		}
	}
	return false
}

func workbookParts(t *testing.T) map[string]string {
	t.Helper()
	data, _, err := Template("xlsx")
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	parts := map[string]string{}
	for _, file := range z.File {
		r, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(r)
		r.Close()
		if err != nil {
			t.Fatal(err)
		}
		parts[file.Name] = string(body)
	}
	return parts
}

func packWorkbook(t *testing.T, parts map[string]string) []byte {
	t.Helper()
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	for name, data := range parts {
		entry, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(entry, data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestXLSXSelectedSheetAndFormulaPolicy(t *testing.T) {
	parts := workbookParts(t)
	workbook := "xl/workbook.xml"
	rels := "xl/_rels/workbook.xml.rels"
	parts[workbook] = strings.Replace(parts[workbook], "</sheets>", `<sheet name="Вторая" sheetId="2" r:id="rId2"/></sheets>`, 1)
	parts[rels] = strings.Replace(parts[rels], "</Relationships>", `<Relationship Id="rId2" Type="`+relation+`worksheet" Target="worksheets/sheet2.xml"/></Relationships>`, 1)
	second := strings.Replace(parts["xl/worksheets/sheet1.xml"], "T001-B-S", "0000123", 1)
	second = strings.Replace(second, `<c r="H2" t="inlineStr"><is><t xml:space="preserve">3990</t></is></c>`, `<c r="H2"><f>1+2</f><v>3</v></c>`, 1)
	parts["xl/worksheets/sheet2.xml"] = second
	data := packWorkbook(t, parts)
	doc, err := Read(t.Context(), data, "xlsx", Options{Sheet: 1})
	if err != nil || len(doc.Sheets) != 2 || doc.Rows[1].Cells[4].Text != "0000123" ||
		!doc.Rows[1].Cells[7].Formula || doc.Rows[1].Cells[7].Text != "" {
		t.Fatalf("second sheet %+v, %v", doc, err)
	}
	page := planFile(t, data, "xlsx", Options{Sheet: 1, Header: 1, Grouping: "id"})
	if page.Items[0].State != "error" || !hasIssue(page.Items[0], "formula_cell", "price", 2) {
		t.Fatalf("formula not blocked: %+v", page)
	}
}

func TestMalformedFormatsAndResourceLimits(t *testing.T) {
	for _, test := range []struct {
		name, format string
		data         []byte
		err          error
	}{
		{"non CSV", "csv", []byte{0xd0, 0xcf, 0x11, 0xe0, 0, 0}, ErrFormat},
		{"unbalanced quoting", "csv", []byte("\"abc"), ErrFormat},
		{"truncated ZIP", "xlsx", []byte("PK\x03\x04broken"), ErrFormat},
		{"XLS", "xlsx", []byte{0xd0, 0xcf, 0x11, 0xe0}, ErrFormat},
		{"file size", "csv", make([]byte, MaxFileBytes+1), ErrLimit},
		{"value length", "csv", []byte(strings.Repeat("x", MaxCellBytes+1)), ErrLimit},
		{"row count", "csv", []byte(strings.Repeat("x,y\n", MaxRows+1)), ErrLimit},
		{"column count", "csv", []byte(strings.Repeat("x,", MaxColumns) + "x"), ErrLimit},
	} {
		t.Run(test.name, func(t *testing.T) {
			if _, err := Read(t.Context(), test.data, test.format, Options{}); !errors.Is(err, test.err) {
				t.Fatalf("got %v, want %v", err, test.err)
			}
		})
	}
	for _, tc := range []struct {
		name   string
		change func(map[string]string)
		want   error
	}{
		{"external relationship", func(m map[string]string) {
			m["_rels/.rels"] = strings.Replace(m["_rels/.rels"], "</Relationships>", `<Relationship Id="other" Target="https://example.test/" TargetMode="External"/></Relationships>`, 1)
		}, ErrFormat},
		{"macro format", func(m map[string]string) {
			m["[Content_Types].xml"] = strings.Replace(m["[Content_Types].xml"], workbookType, "application/vnd.ms-excel.sheet.macroEnabled.main+xml", 1)
		}, ErrFormat},
		{"invalid archive path", func(m map[string]string) { m["../file.xml"] = "<part/>" }, ErrFormat},
		{"expanded workbook limit", func(m map[string]string) { m["extra.xml"] = strings.Repeat(" ", maxExpandedBytes) }, ErrLimit},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parts := workbookParts(t)
			tc.change(parts)
			if _, err := Read(t.Context(), packWorkbook(t, parts), "xlsx", Options{}); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Read(ctx, []byte("x,y"), "csv", Options{}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation %v", err)
	}
}

func TestCSVReportTreatsProductNamesAsText(t *testing.T) {
	for _, value := range []string{"=Название", "+Название", "-Название", "@Название", "\tНазвание", " ＝Название", "  @Название"} {
		data, err := Report(usecase.ImportJob{Results: []usecase.ImportResult{{Name: value, State: "created", SourceRow: 2}}})
		if err != nil {
			t.Fatal(err)
		}
		doc, err := Read(t.Context(), data, "csv", Options{})
		if err != nil || doc.Rows[1].Cells[1].Text != "'"+value {
			t.Fatalf("unsafe cell: %q, %v", data, err)
		}
	}
}
