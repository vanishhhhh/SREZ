package fileimport

import (
	"archive/zip"
	"bytes"
	"encoding/csv"
	"encoding/xml"
	"fmt"
	"strings"
	"unicode"

	"srez/internal/usecase"
)

const CSVType = "text/csv; charset=utf-8"
const XLSXType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

var templateRows = [][]string{
	{"ID товара в источнике", "Название товара", "Описание", "Категория", "SKU", "Цвет", "Размер", "Цена", "Валюта"},
	{"T001", "Футболка Oversize", "Свободный крой\nПлотный хлопок", "Футболки", "T001-B-S", "Чёрный", "S", "3990", "RUB"},
	{"T001", "Футболка Oversize", "", "Футболки", "T001-B-M", "Чёрный", "M", "3990", "RUB"},
	{"T001", "Футболка Oversize", "", "Футболки", "T001-W-S", "Белый", "S", "3990", "RUB"},
}

func csvBytes(rows [][]string) ([]byte, error) {
	out := bytes.NewBufferString("\xef\xbb\xbf")
	writer := csv.NewWriter(out)
	writer.Comma = ';'
	writer.UseCRLF = true
	err := writer.WriteAll(rows)
	return out.Bytes(), err
}

func Template(format string) ([]byte, string, error) {
	switch format {
	case "csv":
		data, err := csvBytes(templateRows)
		return data, CSVType, err
	case "xlsx":
		data, err := xlsxTemplate()
		return data, XLSXType, err
	default:
		return nil, "", ErrFormat
	}
}

func csvSafe(value string) string {
	text := strings.TrimLeftFunc(value, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) })
	if strings.HasPrefix(value, "\t") || strings.HasPrefix(value, "\r") || strings.HasPrefix(value, "\n") ||
		len(text) > 0 && strings.ContainsRune("=+-@＝＋－＠", []rune(text)[0]) {
		return "'" + value
	}
	return value
}

func Report(job usecase.ImportJob) ([]byte, error) {
	rows := [][]string{{"Строка", "Товар", "Статус", "Код", "ID черновика"}}
	for _, item := range job.Results {
		var row, id string
		if item.SourceRow > 0 {
			row = fmt.Sprint(item.SourceRow)
		}
		if item.ProductID != nil {
			id = fmt.Sprint(*item.ProductID)
		}
		rows = append(rows, []string{row, csvSafe(item.Name), item.State, item.Code, id})
	}
	return csvBytes(rows)
}

func xlsxTemplate() ([]byte, error) {
	var sheet bytes.Buffer
	sheet.WriteString(`<worksheet xmlns="` + spreadsheet + `"><sheetData>`)
	for i, values := range templateRows {
		fmt.Fprintf(&sheet, `<row r="%d">`, i+1)
		for j, value := range values {
			fmt.Fprintf(&sheet, `<c r="%c%d" t="inlineStr"><is><t xml:space="preserve">`, 'A'+j, i+1)
			if err := xml.EscapeText(&sheet, []byte(value)); err != nil {
				return nil, err
			}
			sheet.WriteString("</t></is></c>")
		}
		sheet.WriteString("</row>")
	}
	sheet.WriteString("</sheetData></worksheet>")
	var out bytes.Buffer
	archive := zip.NewWriter(&out)
	const rels = "http://schemas.openxmlformats.org/package/2006/relationships"
	parts := [][2]string{
		{"[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
			<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
			<Default Extension="xml" ContentType="application/xml"/>
			<Override PartName="/xl/workbook.xml" ContentType="` + workbookType + `"/>
			<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
			</Types>`},
		{"_rels/.rels", `<Relationships xmlns="` + rels + `"><Relationship Id="rId1" Type="` + relation + `officeDocument" Target="xl/workbook.xml"/></Relationships>`},
		{"xl/workbook.xml", `<workbook xmlns="` + spreadsheet + `" xmlns:r="` + strings.TrimSuffix(relation, "/") + `">
			<sheets><sheet name="Товары" sheetId="1" r:id="rId1"/></sheets></workbook>`},
		{"xl/_rels/workbook.xml.rels", `<Relationships xmlns="` + rels + `"><Relationship Id="rId1" Type="` + relation + `worksheet" Target="worksheets/sheet1.xml"/></Relationships>`},
		{"xl/worksheets/sheet1.xml", sheet.String()},
	}
	for _, part := range parts {
		writer, err := archive.Create(part[0])
		if err != nil {
			return nil, err
		}
		if _, err := writer.Write([]byte(part[1])); err != nil {
			return nil, err
		}
	}
	if err := archive.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
