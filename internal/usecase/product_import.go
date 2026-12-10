package usecase

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"srez/internal/entities"
)

const ImportBatchSize = 20
const ImportVariantLimit = 32

// ImportSource supplies bounded pages of normalized products. Provider-specific
// identifiers, field extraction and source access checks stay in the adapter.
type ImportSource interface {
	Products(context.Context, string) ([]ImportProduct, string, error)
}

type ImportPrice struct {
	Minor *int64 `json:"minor,omitempty,string"`
	State string `json:"state"`
}

type ImportVariant struct {
	ID        string      `json:"id"`
	Color     string      `json:"color"`
	Size      string      `json:"size"`
	SKU       string      `json:"sku"`
	Price     ImportPrice `json:"price"`
	Archived  bool        `json:"archived"`
	Conflict  bool        `json:"characteristic_conflict,omitempty"`
	SourceRow int         `json:"source_row,omitempty"`
}

type ImportProduct struct {
	ID               string                   `json:"id"`
	Name             string                   `json:"name"`
	Description      string                   `json:"description"`
	Category         entities.ProductCategory `json:"category"`
	Currency         string                   `json:"currency"`
	SKU              string                   `json:"sku"`
	Price            ImportPrice              `json:"price"`
	Variants         []ImportVariant          `json:"variants"`
	Archived         bool                     `json:"archived"`
	ArchivedVariants bool                     `json:"archived_variants,omitempty"`
	OverLimit        bool                     `json:"over_limit,omitempty"`
	ExistingID       int64                    `json:"existing_id,omitempty"`
	MappedChild      bool                     `json:"mapped_child,omitempty"`
	SourceRow        int                      `json:"source_row,omitempty"`
	FileKeys         []string                 `json:"file_keys,omitempty"`
	SourceIssues     []ImportIssue            `json:"source_issues,omitempty"`
}

type ImportIssue struct {
	Code     string `json:"code"`
	Severity string `json:"severity"`
	Row      int    `json:"row,omitempty"`
	Field    string `json:"field,omitempty"`
}

type ImportValidationResult struct {
	Product    ImportProduct `json:"product"`
	Issues     []ImportIssue `json:"issues"`
	State      string        `json:"state"`
	Price      *int64        `json:"price,omitempty,string"`
	NeedsPrice bool          `json:"needs_price"`
}

type ImportPreview struct {
	Items []ImportValidationResult `json:"items"`
	Next  string                   `json:"next,omitempty"`
}

type ImportChoice struct {
	Item     int                      `json:"item"`
	Price    *int64                   `json:"price,omitempty,string"`
	Category entities.ProductCategory `json:"category,omitempty"`
}

type ImportResult struct {
	Item      int    `json:"item" db:"item"`
	Name      string `json:"name" db:"name"`
	State     string `json:"state" db:"state"`
	Code      string `json:"code,omitempty" db:"code"`
	ProductID *int64 `json:"product_id,omitempty" db:"product_id"`
	SourceRow int    `json:"source_row,omitempty" db:"source_row"`
}

type ImportJob struct {
	State   string         `json:"state"`
	Total   int            `json:"total"`
	Done    int            `json:"done"`
	Results []ImportResult `json:"results,omitempty"`
}

type ImportSession struct {
	ID        int64          `json:"id"`
	Revision  string         `json:"revision"`
	ExpiresAt time.Time      `json:"expires_at"`
	Preview   *ImportPreview `json:"preview,omitempty"`
	Selection []ImportChoice `json:"selection,omitempty"`
	Job       *ImportJob     `json:"job,omitempty"`
}

type FileImportPreview struct {
	Batches  []int64 `json:"batches"`
	Products int     `json:"products"`
	Variants int     `json:"variants"`
	Ready    int     `json:"ready"`
	Warnings int     `json:"warnings"`
	Errors   int     `json:"errors"`
	Imported int     `json:"imported"`
}

func PlanImport(ctx context.Context, source ImportSource, after string) (ImportPreview, error) {
	products, next, err := source.Products(ctx, after)
	if err != nil {
		return ImportPreview{}, err
	}
	preview := ImportPreview{Items: make([]ImportValidationResult, 0, len(products)), Next: next}
	if len(products) > ImportBatchSize {
		return ImportPreview{}, entities.ErrInvalidValue
	}
	counts := make(map[string]int, len(products))
	for _, p := range products {
		counts[p.ID]++
	}
	for _, p := range products {
		item := validateImport(p)
		if item.State != "imported" {
			for _, issue := range p.SourceIssues {
				item.addIssue(issue)
			}
		}
		item.Product.SourceIssues = nil
		if counts[p.ID] != 1 || !validImportID(p.ID) {
			item.issue("invalid_identity", "error")
		}
		preview.Items = append(preview.Items, item)
	}
	return preview, nil
}

func (r *ImportValidationResult) issue(code, severity string) {
	r.issueAt(code, severity, r.Product.SourceRow)
}

func (r *ImportValidationResult) issueAt(code, severity string, row int) {
	issue := ImportIssue{Code: code, Severity: severity, Row: row}
	if row > 0 {
		issue.Field = importIssueFields[code]
	}
	r.addIssue(issue)
}

var importIssueFields = map[string]string{
	"invalid_name": "name", "invalid_description": "description", "missing_description": "description",
	"missing_category": "category", "invalid_category": "category", "unsupported_currency": "currency",
	"invalid_color": "color", "invalid_size": "size", "invalid_sku": "sku", "duplicate_sku": "sku",
	"missing_price": "price", "price_conflict": "price", "invalid_identity": "id", "product_sku": "sku",
	"duplicate_variant": "color", "characteristic_conflict": "color",
}

func (r *ImportValidationResult) addIssue(issue ImportIssue) {
	if !slices.Contains(r.Issues, issue) {
		r.Issues = append(r.Issues, issue)
	}
	if issue.Severity == "error" {
		r.State = "error"
	} else if r.State == "ready" {
		r.State = "warning"
	}
}

func validImportText(text string) bool {
	return utf8.ValidString(text) && strings.IndexFunc(text, func(r rune) bool {
		return unicode.IsControl(r) && r != '\r' && r != '\n' && r != '\t'
	}) == -1
}

func validImportID(id string) bool {
	return strings.TrimSpace(id) != "" && len(id) <= 255 && validImportText(id) && !strings.ContainsAny(id, "\r\n\t")
}

func validateImport(p ImportProduct) ImportValidationResult {
	p.Name, p.Description = strings.TrimSpace(p.Name), strings.TrimSpace(p.Description)
	r := ImportValidationResult{Product: p, State: "ready", Issues: []ImportIssue{}}
	if p.ExistingID > 0 {
		r.State = "imported"
		return r
	}
	if p.MappedChild {
		r.issue("mapped_variant", "error")
	}
	if p.Archived {
		r.issue("archived_product", "error")
	}
	if p.ArchivedVariants {
		r.issue("archived_variant", "warning")
	}
	if p.OverLimit || len(p.Variants) > ImportVariantLimit {
		r.issue("variant_limit", "error")
	}
	if !validImportText(p.Name) || utf8.RuneCountInString(p.Name) < 2 || utf8.RuneCountInString(p.Name) > 120 {
		r.issue("invalid_name", "error")
	}
	if !validImportText(p.Description) || utf8.RuneCountInString(p.Description) > 5000 {
		r.issue("invalid_description", "error")
	} else if p.Description == "" {
		r.issue("missing_description", "warning")
	}
	if p.Category == "" {
		r.issue("missing_category", "warning")
	}
	if !p.Category.Valid() {
		r.issue("invalid_category", "error")
	}
	if p.Currency != "RUB" {
		r.issue("unsupported_currency", "error")
	}

	prices := make(map[int64]bool)
	addPrice := func(price ImportPrice) {
		if price.State == "unsupported_currency" {
			r.issue("unsupported_currency", "error")
		}
		if price.State == "observed" && price.Minor != nil && *price.Minor >= 0 {
			prices[*price.Minor] = true
		}
	}
	addPrice(p.Price)
	seenIDs := make(map[string]bool)
	seenOptions := make(map[[2]string]bool)
	seenSKU := make(map[string]bool)
	active, observed := 0, 0
	invalidPrice := p.Price.State == "invalid"
	for _, variant := range p.Variants {
		if variant.Archived {
			r.issue("archived_variant", "warning")
			continue
		}
		active++
		if variant.Conflict {
			r.issueAt("characteristic_conflict", "error", variant.SourceRow)
		}
		if !validImportID(variant.ID) || seenIDs[variant.ID] {
			r.issueAt("invalid_identity", "error", variant.SourceRow)
		}
		seenIDs[variant.ID] = true
		if _, err := entities.NewProductColor(1, variant.Color, nil); err != nil || !validImportText(variant.Color) {
			r.issueAt("invalid_color", "error", variant.SourceRow)
		}
		if _, err := entities.NewProductVariant(1, variant.Size, 0, variant.SKU); err != nil || !validImportText(variant.Size) {
			r.issueAt("invalid_size", "error", variant.SourceRow)
		}
		key := [2]string{importTextKey(variant.Color), importTextKey(variant.Size)}
		if seenOptions[key] {
			r.issueAt("duplicate_variant", "error", variant.SourceRow)
		}
		seenOptions[key] = true
		if len(variant.SKU) > 1024 || !validImportText(variant.SKU) {
			r.issueAt("invalid_sku", "error", variant.SourceRow)
		}
		if sku := importTextKey(variant.SKU); sku != "" {
			if seenSKU[sku] {
				r.issueAt("duplicate_sku", "warning", variant.SourceRow)
			}
			seenSKU[sku] = true
		}
		if variant.Price.State == "observed" && variant.Price.Minor != nil && *variant.Price.Minor >= 0 {
			observed++
		}
		invalidPrice = invalidPrice || variant.Price.State == "invalid"
		addPrice(variant.Price)
	}
	if active == 0 {
		r.issue("no_variants", "warning")
		if p.SKU != "" {
			if p.SourceRow > 0 && (len(p.SKU) > 1024 || !validImportText(p.SKU)) {
				r.issue("invalid_sku", "error")
			}
			r.issue("product_sku", "warning")
		}
	}
	switch {
	case len(prices) > 1:
		r.NeedsPrice = true
		r.issue("price_conflict", "warning")
	case invalidPrice || len(prices) == 0 ||
		(p.Price.State != "observed" && observed != active):
		r.NeedsPrice = true
		r.issue("missing_price", "warning")
	default:
		for price := range prices {
			r.Price = &price
		}
	}
	return r
}

func importTextKey(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func ResolveImport(brand int64, plan ImportValidationResult, choice ImportChoice, now time.Time) (*entities.Product, error) {
	if plan.State != "ready" && plan.State != "warning" {
		return nil, entities.ErrInvalidValue
	}
	price := plan.Price
	if plan.NeedsPrice {
		price = choice.Price
	} else if choice.Price != nil {
		return nil, entities.ErrInvalidValue
	}
	if price == nil || *price < 0 {
		return nil, entities.ErrInvalidValue
	}
	p := plan.Product
	if choice.Category != "" {
		if p.Category != "" {
			return nil, entities.ErrInvalidValue
		}
		p.Category = choice.Category
	}
	return entities.NewProduct(brand, p.Name, p.Description, *price, p.Category, nil, now)
}

func CheckImportSelection(brand int64, preview ImportPreview, choices []ImportChoice) ([]ImportChoice, error) {
	if len(choices) == 0 || len(choices) > ImportBatchSize {
		return nil, entities.ErrInvalidValue
	}
	ordered := slices.Clone(choices)
	slices.SortFunc(ordered, func(a, b ImportChoice) int { return cmp.Compare(a.Item, b.Item) })
	for i, choice := range ordered {
		if choice.Item < 0 || choice.Item >= len(preview.Items) || (i > 0 && choice.Item == ordered[i-1].Item) {
			return nil, entities.ErrInvalidValue
		}
		if _, err := ResolveImport(brand, preview.Items[choice.Item], choice, time.Now()); err != nil {
			return nil, fmt.Errorf("invalid import selection: %w", err)
		}
	}
	return ordered, nil
}
