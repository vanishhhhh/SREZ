package bitrix24

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
)

type simulator struct {
	sync.Mutex
	deals  []resultDeal
	lose   string
	writes map[string]int
}

func (s *simulator) RoundTrip(r *http.Request) (*http.Response, error) {
	response := func(status int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	}
	if r.Method != "POST" || r.URL.Host != "pilot.bitrix24.invalid" || r.URL.Scheme != "https" || !strings.HasPrefix(r.URL.Path, "/rest/api/1/") {
		return response(403, "")
	}
	path := strings.Split(r.URL.Path, "/")
	if len(path) != 6 {
		return response(400, "")
	}
	switch path[4] {
	case "srez_mock_denied":
		return response(403, "")
	case "srez_mock_offline":
		return response(503, "")
	case "srez_mock_valid_1", "srez_mock_valid_2":
	default:
		return response(401, "")
	}
	if r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Accept") != "application/json" {
		return response(400, "")
	}
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return response(400, "")
	}
	var body struct{ Filter json.RawMessage }
	if json.Unmarshal(raw, &body) != nil {
		return response(400, "")
	}
	var items string
	switch path[5] {
	case "crm.deal.list", "crm.deal.add", "crm.deal.productrow.list", "crm.deal.productrow.replace", "crm.deal.update":
		return s.execute(r, strings.TrimPrefix(path[5], "crm.deal."), raw)
	case "crm.deal.field.list":
		items = `[{"name":"title","editable":true},{"name":"stageId","editable":true},{"name":"categoryId","editable":true},
   {"name":"currencyId","editable":true},{"name":"assignedById","editable":true},{"name":"opportunity","type":"double"},
   {"name":"isManualOpportunity","editable":true},{"name":"UF_CRM_SREZ","type":"string","editable":true,"filterable":true},
   {"name":"UF_CRM_PAYMENT","type":"string","editable":true,"filterable":false}]`
	case "crm.deal.category.list":
		items = `[{"id":0,"name":"Основная"},{"id":7,"name":"Интернет-магазин"}]`
	case "crm.deal.category.stage.list":
		switch string(body.Filter) {
		case `["categoryId","=",0]`:
			items = `[{"categoryId":0,"stageId":"NEW","name":"Новая"}]`
		case `["categoryId","=",7]`:
			items = `[{"categoryId":7,"stageId":"C7:NEW","name":"Проверка SREZ"},{"categoryId":7,"stageId":"C7:PREPARATION","name":"Подготовка"}]`
		default:
			return response(400, "")
		}
	default:
		return response(403, "")
	}
	return response(200, `{"result":{"items":`+items+`}}`)
}
