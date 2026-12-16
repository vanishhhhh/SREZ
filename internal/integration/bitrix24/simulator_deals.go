package bitrix24

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strconv"
)

type resultDeal struct {
	Record
	rows []Row
}

// Keep the fixture independent of the client DTOs. Reject the old
// simulator-only payloads (flat filters, productRows, and rows on update).
func (s *simulator) execute(r *http.Request, m string, raw []byte) (*http.Response, error) {
	s.Lock()
	defer s.Unlock()
	if err := r.Context().Err(); err != nil {
		return nil, err
	}
	bad := func() (*http.Response, error) { return &http.Response{StatusCode: 409, Body: http.NoBody}, nil }
	var b struct {
		ID, OwnerID int64
		Fields      map[string]json.RawMessage
		Filter      [][]json.RawMessage
		Select      []string
		Pagination  struct{ Limit, Page int }
		Order       map[string]string
		Items       []struct {
			ProductName    string
			Quantity, Sort int64
			Price          json.Number
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&b) != nil {
		return bad()
	}
	write := m == "add" || m == "update" || m == "productrow.replace"
	if write != (r.Header.Get("Idempotency-Key") != "") {
		return bad()
	}
	filter := func(name string, v any) bool {
		return len(b.Filter) == 1 && len(b.Filter[0]) == 3 && string(b.Filter[0][0]) == strconv.Quote(name) && string(b.Filter[0][1]) == `"="` && json.Unmarshal(b.Filter[0][2], v) == nil
	}
	out := map[string]any{}
	switch m {
	case "list":
		var key string
		if !filter("UF_CRM_SREZ", &key) || key == "" || b.Pagination.Limit != 2 || b.Pagination.Page != 1 || !slices.Contains(b.Select, "opportunity") {
			return bad()
		}
		items := []map[string]any{}
		for _, d := range s.deals {
			if d.Key == key {
				items = append(items, map[string]any{"id": d.ID, "title": d.Title, "UF_CRM_SREZ": key, "UF_CRM_PAYMENT": d.Payment,
					"stageId": d.Stage, "assignedById": d.Owner, "categoryId": d.Category, "currencyId": d.Currency, "isManualOpportunity": d.Manual, "opportunity": json.Number(d.Amount)})
				if len(items) == 2 {
					break
				}
			}
		}
		out["items"] = items
	case "add":
		var d Record
		for k, v := range map[string]any{"title": &d.Title, "stageId": &d.Stage, "categoryId": &d.Category, "currencyId": &d.Currency,
			"UF_CRM_SREZ": &d.Key, "UF_CRM_PAYMENT": &d.Payment, "isManualOpportunity": &d.Manual} {
			if json.Unmarshal(b.Fields[k], v) != nil {
				return bad()
			}
		}
		if owner, ok := b.Fields["assignedById"]; ok && json.Unmarshal(owner, &d.Owner) != nil {
			return bad()
		}
		if d.Key == "" || d.Title == "" || d.Manual || d.Category != 7 || d.Stage != "C7:NEW" || d.Currency != "RUB" || d.Payment != "paid" {
			return bad()
		}
		d.ID = int64(len(s.deals) + 1)
		d.Amount = "0.00"
		s.deals = append(s.deals, resultDeal{d, []Row{}})
		out["id"] = d.ID
	default:
		id := b.ID
		if m == "productrow.list" {
			if !filter("ownerId", &id) || b.Pagination.Page < 1 || b.Pagination.Limit != 50 || !slices.Contains(b.Select, "price") {
				return bad()
			}
		}
		if m == "productrow.replace" {
			id = b.OwnerID
		}
		if id <= 0 || id > int64(len(s.deals)) {
			return bad()
		}
		d := &s.deals[id-1]
		switch m {
		case "productrow.replace":
			if len(d.rows) != 0 || len(b.Items) == 0 || d.Stage != "C7:NEW" {
				return bad()
			}
			var total int64
			var rows []Row
			ids := []map[string]int{}
			for j, item := range b.Items {
				n, ok := decimal(item.Price, 2)
				if !ok || item.Quantity <= 0 || item.ProductName == "" || item.Sort != int64(j+1) {
					return bad()
				}
				rows = append(rows, Row{item.ProductName, item.Quantity, money(n)})
				total += n * item.Quantity
				ids = append(ids, map[string]int{"id": j + 1})
			}
			d.Amount = money(total)
			d.rows = rows
			out["items"] = ids
		case "productrow.list":
			items := []map[string]any{}
			start := (b.Pagination.Page - 1) * 50
			for j := start; j < len(d.rows) && j < start+50; j++ {
				row := d.rows[j]
				items = append(items, map[string]any{"id": j + 1, "ownerId": id, "productId": 0, "productName": row.Name, "quantity": row.Quantity, "price": json.Number(row.Price)})
			}
			out["items"] = items
		case "update":
			if d.Stage != "C7:NEW" || len(b.Fields) != 1 || string(b.Fields["stageId"]) != `"C7:PREPARATION"` || len(d.rows) == 0 {
				return bad()
			}
			d.Stage = "C7:PREPARATION"
			out["result"] = true
		default:
			return bad()
		}
	}
	if s.writes == nil {
		s.writes = map[string]int{}
	}
	s.writes[m]++
	if m == s.lose {
		s.lose = ""
		return nil, io.ErrUnexpectedEOF
	}
	data, err := json.Marshal(map[string]any{"result": out})
	if err != nil {
		return bad()
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data))}, nil
}
