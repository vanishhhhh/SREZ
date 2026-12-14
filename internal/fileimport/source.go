package fileimport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/big"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"srez/internal/entities"
	"srez/internal/usecase"
)

var fields = []string{"id", "name", "description", "category", "sku", "color", "size", "price", "currency"}

var headers = map[string][]string{
	"id":          {"id", "id товара", "id товара в источнике", "product id"},
	"name":        {"name", "название", "название товара", "наименование", "наименование товара"},
	"description": {"description", "описание"},
	"category":    {"category", "категория"},
	"sku":         {"sku", "артикул"},
	"color":       {"color", "цвет", "расцветка"},
	"size":        {"size", "размер"},
	"price":       {"price", "цена", "стоимость"},
	"currency":    {"currency", "валюта"},
}

func suggestMapping(cells []Cell) map[string]int {
	out := map[string]int{}
	for i, cell := range cells {
		for _, field := range fields {
			if _, seen := out[field]; !seen && slices.Contains(headers[field], keyText(cell.Text)) {
				out[field] = i
			}
		}
	}
	return out
}

func keyText(value string) string { return strings.ToLower(strings.TrimSpace(value)) }

type fileSource struct{ products []usecase.ImportProduct }
type CSVImportSource struct{ fileSource }
type ExcelImportSource struct{ fileSource }

func (s fileSource) Products(ctx context.Context, after string) ([]usecase.ImportProduct, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	start := 0
	if after != "" {
		var err error
		start, err = strconv.Atoi(after)
		if err != nil || start < 0 || start >= len(s.products) {
			return nil, "", ErrOptions
		}
	}
	end := min(start+usecase.ImportBatchSize, len(s.products))
	next := ""
	if end < len(s.products) {
		next = strconv.Itoa(end)
	}
	return s.products[start:end], next, nil
}

func fileKey(value string) string {
	x := sha256.Sum256([]byte(value))
	return hex.EncodeToString(x[:])
}

func NewSource(ctx context.Context, doc Document, format, digest string, options Options) (usecase.ImportSource, error) {
	header := doc.headerCells(options.Header)
	if len(header) == 0 || (options.Grouping != "row" && options.Grouping != "id") {
		return nil, ErrOptions
	}
	columns := map[int]bool{}
	for field, column := range options.Mapping {
		if !slices.Contains(fields, field) || column < 0 || column >= len(header) || columns[column] {
			return nil, ErrOptions
		}
		columns[column] = true
	}
	required := []string{"name", "price", "currency"}
	if options.Grouping == "id" {
		required = append(required, "id")
	}
	for _, field := range required {
		if _, ok := options.Mapping[field]; !ok {
			return nil, ErrOptions
		}
	}
	products, err := normalize(ctx, doc, digest, options)
	if err != nil {
		return nil, err
	}
	switch format {
	case "csv":
		return CSVImportSource{fileSource{products}}, nil
	case "xlsx":
		return ExcelImportSource{fileSource{products}}, nil
	default:
		return nil, ErrFormat
	}
}

type fileRow struct {
	values map[string]string
	issues []usecase.ImportIssue
}

func rowValues(row Row, mapping map[string]int) (fileRow, bool) {
	out := fileRow{values: make(map[string]string, len(mapping))}
	hasData := false
	for _, field := range fields {
		column, ok := mapping[field]
		if !ok || column >= len(row.Cells) {
			continue
		}
		cell := row.Cells[column]
		out.values[field] = strings.TrimSpace(cell.Text)
		hasData = hasData || out.values[field] != "" || cell.Formula || cell.Invalid
		switch {
		case cell.Formula:
			out.issues = append(out.issues, fileIssue(row.Number, field, "formula_cell", "error"))
		case cell.Invalid:
			out.issues = append(out.issues, fileIssue(row.Number, field, "unsupported_cell", "error"))
		}
	}
	return out, hasData
}

func fileIssue(row int, field, code, severity string) usecase.ImportIssue {
	return usecase.ImportIssue{Code: code, Severity: severity, Row: row, Field: field}
}

type productRows struct {
	product    usecase.ImportProduct
	first      fileRow
	signatures map[string]bool
}

func normalize(ctx context.Context, doc Document, digest string, options Options) ([]usecase.ImportProduct, error) {
	var groups []*productRows
	byKey := make(map[string]*productRows)
	addRow := func(p *usecase.ImportProduct, row int, field, code, severity string) {
		if len(p.SourceIssues) < 128 {
			p.SourceIssues = append(p.SourceIssues, fileIssue(row, field, code, severity))
		}
	}
	for _, row := range doc.Rows {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if row.Number <= options.Header {
			continue
		}
		raw, hasData := rowValues(row, options.Mapping)
		if !hasData {
			continue
		}
		rowKey := fileKey(fmt.Sprintf("row:%s:%d:%d", digest, options.Sheet, row.Number))
		key := rowKey
		explicit := raw.values["id"]
		if options.Grouping == "id" && explicit != "" {
			key = fileKey("group:" + explicit)
		}
		group := byKey[key]
		if group == nil {
			if len(groups) >= MaxProducts {
				return nil, ErrLimit
			}
			product := usecase.ImportProduct{ID: key, SourceRow: row.Number, Price: usecase.ImportPrice{State: "missing"}, Variants: []usecase.ImportVariant{}}
			if key != rowKey {
				product.FileKeys = []string{key}
			}
			group = &productRows{product: product, first: raw, signatures: make(map[string]bool)}
			groups = append(groups, group)
			byKey[key] = group
		}
		p := &group.product
		if len(p.FileKeys) >= usecase.ImportVariantLimit+1 {
			p.OverLimit = true
			continue
		}
		p.FileKeys = append(p.FileKeys, rowKey)
		for _, issue := range raw.issues {
			addRow(p, row.Number, issue.Field, issue.Code, issue.Severity)
		}
		if options.Grouping == "id" && (explicit == "" || len(explicit) > 255 || strings.ContainsAny(explicit, "\r\n\t")) {
			addRow(p, row.Number, "id", "invalid_identity", "error")
		}
		for _, field := range []string{"name", "description", "category", "currency"} {
			v := raw.values[field]
			if v == "" {
				continue
			}
			if field == "currency" {
				v = strings.ToUpper(v)
				raw.values[field] = v
			}
			if group.first.values[field] == "" || row.Number == p.SourceRow {
				group.first.values[field] = v
			} else if group.first.values[field] != v {
				addRow(p, row.Number, field, "product_field_conflict", "error")
			}
		}
		signature := sha256.New()
		for _, field := range fields {
			value := raw.values[field]
			fmt.Fprintf(signature, "%d:%s", len(value), value)
		}
		fingerprint := string(signature.Sum(nil))
		if group.signatures[fingerprint] {
			addRow(p, row.Number, "", "duplicate_row", "error")
		}
		group.signatures[fingerprint] = true

		price := parsePrice(raw.values["price"])
		if price.State == "invalid" {
			addRow(p, row.Number, "price", "invalid_file_price", "error")
		}
		variant := usecase.ImportVariant{
			ID: rowKey, Color: raw.values["color"], Size: raw.values["size"],
			SKU: raw.values["sku"], Price: price, SourceRow: row.Number,
		}
		if row.Number == p.SourceRow && variant.Color == "" && variant.Size == "" {
			p.SKU, p.Price = variant.SKU, price
		} else {
			p.Variants = append(p.Variants, variant)
		}
	}
	if len(groups) == 0 {
		return nil, ErrOptions
	}
	out := make([]usecase.ImportProduct, 0, len(groups))
	for _, group := range groups {
		p := group.product
		p.Name = group.first.values["name"]
		p.Description = group.first.values["description"]
		p.Category = category(group.first.values["category"])
		p.Currency = group.first.values["currency"]
		if len(p.Variants) > 0 && p.Variants[0].SourceRow != p.SourceRow {
			addRow(&p, p.SourceRow, "color", "mixed_product_rows", "error")
		}
		out = append(out, p)
	}
	// Mark duplicate source rows across separate row-mode products without merging them.
	if options.Grouping == "row" {
		first := map[string]int{}
		for i, group := range groups {
			for signature := range group.signatures {
				if j, exists := first[signature]; exists {
					addRow(&out[j], out[j].SourceRow, "", "duplicate_row", "error")
					addRow(&out[i], out[i].SourceRow, "", "duplicate_row", "error")
				} else {
					first[signature] = i
				}
			}
		}
	}
	return out, nil
}

func category(value string) entities.ProductCategory {
	switch keyText(value) {
	case "футболка", "футболки", "tshirt":
		return entities.CategoryTShirt
	case "худи", "hoodie":
		return entities.CategoryHoodie
	case "брюки", "штаны", "pants":
		return entities.CategoryPants
	case "верхняя одежда", "outerwear":
		return entities.CategoryOuterwear
	case "обувь", "footwear":
		return entities.CategoryFootwear
	case "аксессуары", "accessories":
		return entities.CategoryAccessories
	case "другое", "other":
		return entities.CategoryOther
	default:
		return entities.ProductCategory(value)
	}
}

var decimal = regexp.MustCompile(`^([0-9]{1,24})(?:[.,]([0-9]{1,24}))?(?:[eE]([+-]?[0-9]{1,2}))?$`)

func parsePrice(value string) usecase.ImportPrice {
	if value == "" {
		return usecase.ImportPrice{State: "missing"}
	}
	invalid := usecase.ImportPrice{State: "invalid"}
	parts := decimal.FindStringSubmatch(value)
	if parts == nil {
		return invalid
	}
	exponent, _ := strconv.Atoi(parts[3])
	digits := strings.TrimLeft(parts[1]+parts[2], "0")
	if digits == "" {
		digits = "0"
	}
	shift := 2 + exponent - len(parts[2])
	if digits != "0" {
		if shift >= 0 {
			digits += strings.Repeat("0", shift)
		} else {
			cut := len(digits) + shift
			if cut <= 0 || strings.Trim(digits[cut:], "0") != "" {
				return invalid
			}
			digits = digits[:cut]
		}
	}
	number, ok := new(big.Int).SetString(digits, 10)
	if !ok || !number.IsInt64() {
		return invalid
	}
	cents := number.Int64()
	return usecase.ImportPrice{State: "observed", Minor: &cents}
}
