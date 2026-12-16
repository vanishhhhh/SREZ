package bitrix24

import (
	"encoding/json"
	i "srez/internal/integration"
	"testing"
)

func TestRecoverDeal(t *testing.T) {
	for _, lost := range []string{"add", "productrow.replace", "update", "manual", "duplicate", "missing", "amount"} {
		t.Run(lost, func(t *testing.T) {
			var s Snapshot
			if err := json.Unmarshal([]byte(`{"key":"local:1:bitrix24:p:2","title":"A","payment":"paid","keyField":"UF_CRM_SREZ","categoryId":7,"stageId":"C7:NEW","totalKopecks":299999,"items":[{"name":"A","size":"S","color":"red","rows":[[2,100000],[1,99999]]}]}`), &s); err != nil {
				t.Fatal(err)
			}
			sim := &simulator{lose: lost}
			switch lost {
			case "manual", "duplicate", "missing":
				sim.lose = "add"
			case "amount":
				sim.lose = "productrow.replace"
			}
			p := Progress{Phase: "search"}
			run := func() (string, error) {
				client := &Adapter{transport: sim}
				return client.Deliver(t.Context(), i.Secret("https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_1/"), s, "C7:PREPARATION", p, func(next Progress) error { p = next; return nil })
			}
			if _, err := run(); err == nil {
				t.Fatal("expected lost response")
			}
			want := "verified"
			var delayed []resultDeal
			switch lost {
			case "manual":
				sim.deals[0].rows = []Row{{"manual", 1, "12.00"}}
				want = "manual_rows"
			case "duplicate":
				sim.deals = append(sim.deals, sim.deals[0])
				want = "ambiguous"
			case "missing":
				delayed = sim.deals
				sim.deals = nil
				want = "missing"
			case "amount":
				sim.deals[0].Amount = "3000.00"
				want = "amount"
			}
			got, err := run()
			if got != want || (err != nil) != (lost == "missing") || sim.writes["add"] != 1 {
				t.Fatal(got, err, sim.writes)
			}
			if lost == "missing" {
				sim.deals = delayed
				got, err = run()
				if err != nil || got != "verified" || len(sim.deals) != 1 || sim.writes["add"] != 1 {
					t.Fatalf("delayed discovery repeated creation or did not resume: %s %v %v", got, err, sim.writes)
				}
				want = "verified"
			}
			if want == "verified" {
				if _, err = run(); err != nil || len(sim.deals) != 1 || sim.writes["productrow.replace"] != 1 || sim.writes["update"] != 1 {
					t.Fatal(sim.writes)
				}
			} else if sim.writes["update"] != 0 || lost == "manual" && sim.deals[0].rows[0].Name != "manual" {
				t.Fatal(sim.writes)
			}
		})
	}
}
