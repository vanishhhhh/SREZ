package bitrix24

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	i "srez/internal/integration"
)

type Snapshot struct {
	Key, Title, KeyField, StageID, Payment  string
	CategoryID, ResponsibleID, TotalKopecks int64
	Items                                   []SnapshotItem
}
type SnapshotItem struct {
	Name, Color, Size string
	Rows              [][2]int64
}
type Row struct {
	Name     string
	Quantity int64
	Price    string
}
type Record struct {
	Manual   bool
	ID       int64
	Title    string
	Key      string
	Stage    string
	Category int64
	Owner    int64
	Currency string
	Payment  string
	Amount   string
}

func money(v int64) string { return fmt.Sprintf("%d.%02d", v/100, v%100) }

// Normalize monetary values without passing through binary floating point.
// Never round a discrepancy away, including a fraction of a kopeck.
func decimal(n json.Number, scale int) (int64, bool) {
	whole, frac, _ := strings.Cut(string(n), ".")
	if whole == "" || len(whole) > 18 || strings.HasPrefix(whole, "-") {
		return 0, false
	}
	frac = strings.TrimRight(frac, "0")
	if len(frac) > scale {
		return 0, false
	}
	v, err := strconv.ParseInt(whole+frac+strings.Repeat("0", scale-len(frac)), 10, 64)
	return v, err == nil
}

type dealTarget struct{ paymentField, work string }

func (a *Adapter) checkTarget(ctx context.Context, c i.Credentials, s Snapshot, t dealTarget) error {
	opts, info, err := a.discover(ctx, c)
	if err != nil {
		return err
	}
	values := t.fields(s)
	if !slices.Contains(opts.Fields, s.KeyField) || info[t.paymentField].Type != "string" || info["opportunity"].Name == "" {
		return failure(i.PermissionDenied)
	}
	for name := range values {
		if !info[name].Editable || info[name].Multiple {
			return failure(i.PermissionDenied)
		}
	}
	for name, meta := range info {
		if _, ok := values[name]; !ok && slices.Contains(meta.Required, "add") {
			return failure(i.InvalidConfig)
		}
	}
	for _, f := range opts.Funnels {
		if f.ID != s.CategoryID {
			continue
		}
		start, work := false, false
		for _, stage := range f.Stages {
			start = start || stage.ID == s.StageID
			work = work || stage.ID == t.work
		}
		if start && work {
			return nil
		}
	}
	return failure(i.InvalidConfig)
}

func (t dealTarget) fields(s Snapshot) map[string]any {
	f := map[string]any{
		"title": s.Title, "categoryId": s.CategoryID, "stageId": s.StageID,
		"currencyId": "RUB", "isManualOpportunity": false, s.KeyField: s.Key, t.paymentField: s.Payment,
	}
	if s.ResponsibleID > 0 {
		f["assignedById"] = s.ResponsibleID
	}
	return f
}

// A page of two is sufficient to detect ambiguity. REST 3.0 omits total.
func (a *Adapter) find(ctx context.Context, c i.Credentials, s Snapshot, t dealTarget) ([]Record, error) {
	var found struct{ Items []json.RawMessage }
	err := a.post(ctx, c, "list", map[string]any{
		"select": []string{"id", "title", "categoryId", "stageId", "currencyId", "opportunity", "isManualOpportunity", "assignedById", s.KeyField, t.paymentField},
		"filter": [][]string{{s.KeyField, "=", s.Key}}, "pagination": pagination{2, 1},
	}, "", &found)
	if err != nil {
		return nil, err
	}
	if found.Items == nil {
		return nil, failure(i.InvalidResponse)
	}
	var deals []Record
	for _, raw := range found.Items {
		var d struct {
			ID                         int64
			Title, StageID, CurrencyID string
			CategoryID, AssignedByID   *int64
			Opportunity                json.Number
			IsManualOpportunity        *bool
		}
		var custom map[string]json.RawMessage
		var key, payment string
		if json.Unmarshal(raw, &d) != nil || d.ID <= 0 || d.CategoryID == nil || d.IsManualOpportunity == nil ||
			json.Unmarshal(raw, &custom) != nil || json.Unmarshal(custom[s.KeyField], &key) != nil || key != s.Key ||
			json.Unmarshal(custom[t.paymentField], &payment) != nil {
			return nil, failure(i.InvalidResponse)
		}
		amount, ok := decimal(d.Opportunity, 2)
		if !ok {
			return nil, failure(i.InvalidResponse)
		}
		var owner int64
		if d.AssignedByID != nil {
			owner = *d.AssignedByID
		}
		deals = append(deals, Record{ID: d.ID, Title: d.Title, Key: key, Payment: payment, Stage: d.StageID, Category: *d.CategoryID, Owner: owner,
			Currency: d.CurrencyID, Amount: money(amount), Manual: *d.IsManualOpportunity})
	}
	return deals, nil
}

type productRow struct {
	ID, OwnerID     int64
	ProductID       *int64
	ProductName     string
	Price, Quantity json.Number
}

func rowSelect() []string {
	return []string{"id", "ownerId", "productId", "productName", "quantity", "price"}
}

func (a *Adapter) readRows(ctx context.Context, c i.Credentials, id int64) ([]Row, error) {
	items, err := listPages[productRow](ctx, a, c, "productrow.list", map[string]any{
		"filter": [][]any{{"ownerId", "=", id}}, "select": rowSelect(), "order": map[string]string{"sort": "asc"},
	}, 1000)
	if err != nil {
		return nil, err
	}
	rows := make([]Row, 0, len(items))
	seen := map[int64]bool{}
	for _, r := range items {
		quantity, valid := decimal(r.Quantity, 0)
		price, ok := decimal(r.Price, 2)
		if !ok || !valid || r.OwnerID != id || r.ID <= 0 || seen[r.ID] || r.ProductID == nil || quantity <= 0 || r.ProductName == "" {
			return nil, failure(i.InvalidResponse)
		}
		if *r.ProductID != 0 {
			return nil, failure(i.RequestRejected)
		}
		seen[r.ID] = true
		rows = append(rows, Row{r.ProductName, quantity, money(price)})
	}
	return rows, nil
}

func (a *Adapter) replace(ctx context.Context, c i.Credentials, id int64, key string, rows []Row) error {
	if len(rows) == 0 || len(rows) > 1000 || id <= 0 {
		return failure(i.InvalidConfig)
	}
	items := make([]map[string]any, len(rows))
	for j, r := range rows {
		items[j] = map[string]any{"productName": r.Name, "price": json.Number(r.Price), "quantity": r.Quantity, "sort": j + 1}
	}
	var out struct{ Items []struct{ ID int64 } }
	if err := a.post(ctx, c, "productrow.replace", map[string]any{"ownerId": id, "items": items, "select": []string{"id"}}, key, &out); err != nil {
		return err
	}
	if len(out.Items) != len(items) {
		return failure(i.InvalidResponse)
	}
	for _, item := range out.Items {
		if item.ID <= 0 {
			return failure(i.InvalidResponse)
		}
	}
	return nil
}

type Progress struct {
	Phase string
	ID    int64
}
type Checkpoint func(Progress) error

// Deliver is reserved for the existing simulated queue. A cloud adapter
// cannot receive an order snapshot from this API.
func (a *Adapter) Deliver(ctx context.Context, c i.Credentials, s Snapshot, work string, p Progress, save Checkpoint) (string, error) {
	if a.host != "" || s.KeyField != "UF_CRM_SREZ" || s.CategoryID != 7 || s.StageID != "C7:NEW" || work != "C7:PREPARATION" {
		return "settings", nil
	}
	return a.deliver(ctx, c, s, dealTarget{"UF_CRM_PAYMENT", work}, p, save)
}

func (a *Adapter) deliver(ctx context.Context, c i.Credentials, s Snapshot, t dealTarget, p Progress, save Checkpoint) (string, error) {
	if save == nil || s.Key == "" || s.Title == "" || s.TotalKopecks <= 0 || s.Payment != "paid" || s.ResponsibleID < 0 || s.CategoryID < 0 ||
		!field.MatchString(s.KeyField) || !field.MatchString(t.paymentField) || s.KeyField == t.paymentField || t.work == s.StageID {
		return "settings", nil
	}
	var rows []Row
	remaining := s.TotalKopecks
	for _, item := range s.Items {
		for _, r := range item.Rows {
			if r[0] <= 0 || r[1] < 0 || r[1] > remaining/r[0] {
				return "amount", nil
			}
			remaining -= r[0] * r[1]
			rows = append(rows, Row{item.Name + " · " + item.Color + " · " + item.Size, r[0], money(r[1])})
		}
	}
	if remaining != 0 || len(rows) > 1000 {
		return "amount", nil
	}

	if err := a.checkTarget(ctx, c, s, t); err != nil {
		return "connection", err
	}
	work := t.work
	want := Record{Key: s.Key, Title: s.Title, Stage: s.StageID, Category: s.CategoryID, Owner: s.ResponsibleID, Currency: "RUB", Payment: "paid"}
	for step := 0; step < 4; step++ {
		found, err := a.find(ctx, c, s, t)
		if err != nil {
			return "search", err
		}
		if len(found) > 1 {
			return "ambiguous", nil
		}
		if len(found) == 0 {
			if p.ID != 0 || p.Phase != "search" {
				return "missing", failure(i.ProviderUnavailable)
			}
			p.Phase = "creating"
			if err = save(p); err != nil {
				return "", err
			}
			var added struct{ ID int64 }
			err = a.post(ctx, c, "add", map[string]any{"fields": t.fields(s)}, s.Key, &added)
			if err != nil {
				return "creating", err
			}
			if added.ID <= 0 {
				return "creating", failure(i.InvalidResponse)
			}
			p = Progress{"linked", added.ID}
			if err = save(p); err != nil {
				return "", err
			}
			continue
		}
		got := found[0]
		if got.ID <= 0 || p.ID != 0 && p.ID != got.ID {
			return "identity", nil
		}
		expected := want
		expected.ID = got.ID
		if s.ResponsibleID == 0 {
			expected.Owner = got.Owner
		}
		expected.Amount = got.Amount
		expected.Stage = got.Stage
		if got != expected || got.Stage != work && got.Stage != want.Stage {
			return "changed", nil
		}
		if p.Phase == "search" {
			return "existing", nil
		}
		if p.Phase == "creating" {
			p = Progress{"linked", got.ID}
			if err = save(p); err != nil {
				return "", err
			}
		}
		current, err := a.readRows(ctx, c, p.ID)
		if err != nil {
			return "rows", err
		}
		if current == nil {
			return "rows", failure(i.InvalidResponse)
		}
		if len(current) == 0 && p.Phase == "linked" && got.Stage == want.Stage && got.Amount == "0.00" {
			p.Phase = "writing"
			if err = save(p); err != nil {
				return "", err
			}
			if err = a.replace(ctx, c, p.ID, s.Key, rows); err != nil {
				return "writing", err
			}
			continue
		}
		if p.Phase == "linked" || !slices.Equal(rows, current) {
			return "manual_rows", nil
		}
		if got.Amount != money(s.TotalKopecks) {
			return "amount", nil
		}
		if got.Stage == work && p.Phase == "moving" {
			return "verified", nil
		}
		if got.Stage != want.Stage || p.Phase == "moving" {
			return "stage", nil
		}
		p.Phase = "moving"
		if err = save(p); err != nil {
			return "", err
		}
		var updated struct{ Result bool }
		if err = a.post(ctx, c, "update", map[string]any{"id": p.ID, "fields": map[string]string{"stageId": work}}, s.Key, &updated); err != nil {
			return "moving", err
		}
		if !updated.Result {
			return "moving", failure(i.InvalidResponse)
		}
	}
	return "unverified", nil
}
