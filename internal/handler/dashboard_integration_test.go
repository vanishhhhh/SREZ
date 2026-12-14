package handler

import (
	"fmt"
	"strings"
	"testing"
)

func TestPostgresDashboardHTTP(t *testing.T) {
	h, _ := newPVMHTTP(t)
	owner, _ := pvmAccount(t, h, "dashboard_http_owner")
	staff, _ := pvmAccount(t, h, "dashboard_http_staff")
	brand := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Dashboard QA","slug":"dashboard-qa"}`, 201))
	path := fmt.Sprintf("/workspace/brands/%d/dashboard", brand.ID)
	pvmHTTPClient{t: t, h: h}.call("GET", path, "", 401)
	staff.call("GET", path, "", 404)
	owner.call("GET", path+"?from=2026-01-01&until=2026-04-02", "", 400)
	allowed := owner.call("GET", path, "", 200)
	if allowed.Header().Get("Cache-Control") != "no-store" || !strings.Contains(allowed.Body.String(), `"commercial":null`) {
		t.Fatal("incorrect owner summary or caching")
	}
	invite := fmt.Sprintf("/brands/%d/invitations", brand.ID)
	owner.call("POST", invite, `{"username":"dashboard_http_staff","grants":["support"]}`, 201)
	staff.call("POST", invite+"/accept", `{}`, 200)
	denied := staff.call("GET", path, "", 200)
	if denied.Header().Get("Cache-Control") != "no-store" ||
		strings.Contains(denied.Body.String(), `"finance"`) || strings.Contains(denied.Body.String(), `"catalog"`) ||
		!strings.Contains(denied.Body.String(), `"fulfillment":[]`) {
		t.Fatal("Support JSON leaked restricted fields or omitted fulfillment")
	}
}
