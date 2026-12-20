package knobs

import (
	"os"
	"strings"
	"testing"
)

func TestNormalize(t *testing.T) {
	raw, err := os.ReadFile("../../config/knobs.env.example")
	if err != nil {
		t.Fatal(err)
	}
	sample := strings.ReplaceAll(string(raw), "\r\n", "\n")
	var out strings.Builder
	if err := Normalize(strings.NewReader(sample), &out); err != nil {
		t.Fatal(err)
	}
	if strings.Count(out.String(), "\n") != 19 || !strings.HasSuffix(out.String(), "SREZ_VALIDATE_KNOBS=true\n") {
		t.Fatal("incomplete validated output")
	}
	for _, change := range [][2]string{
		{"MAX_WRITE=3", "MAX_WRITE=6"}, {"ATTEMPTS=10", "ATTEMPTS=0"}, {"MODE=test", "MODE=live"},
		{"MINUTE_LIMIT=10", "MINUTE_LIMIT=51"}, {"_IMPORT_ENABLED=false", "_IMPORT_ENABLED=yes"},
		{"CRM_PILOT_BRANDS=", "CRM_PILOT_BRANDS=1,1"}, {"CRM_PILOT_BRANDS=", "CRM_PILOT_BRANDS=1,$SECRET"},
		{"CRM_ENABLED=false", "CRM_ENABLED=true"}, {"PAYMENTS_ENABLED=false", "PAYMENTS_ENABLED=true"},
		{"SREZ_AUTH_ATTEMPTS=10", ""}, {"# ", "SREZ_JWT_KEY=SECRET"},
		{"# ", "SREZ_AUTH_ATTEMPTS=1\n# "},
	} {
		out.Reset()
		err := Normalize(strings.NewReader(strings.Replace(sample, change[0], change[1], 1)), &out)
		if err == nil || out.Len() != 0 || strings.Contains(err.Error(), "SECRET") {
			t.Errorf("failed rejection for %s", change[0])
		}
	}
}

func TestExport(t *testing.T) {
	raw, err := os.ReadFile("../../config/knobs.env.example")
	if err != nil {
		t.Fatal(err)
	}
	enabled := strings.NewReplacer("_ENABLED=false", "_ENABLED=true", "CRM_PILOT_BRANDS=", "CRM_PILOT_BRANDS=1,2", "BITRIX24_PILOT_BRANDS=", "BITRIX24_PILOT_BRANDS=2,3").Replace(string(raw))
	var out strings.Builder
	if err := Normalize(strings.NewReader(enabled), &out); err != nil {
		t.Fatal(err)
	}
	if err := Normalize(strings.NewReader(strings.Replace(enabled, "=1,2", "=all", 1)), &out); err != nil {
		t.Fatal(err)
	}
	if Normalize(strings.NewReader(strings.Replace(enabled, "=2,3", "=all", 1)), &out) == nil {
		t.Fatal("Bitrix24 still requires an explicit allowlist")
	}
	if Normalize(strings.NewReader(strings.Replace(enabled, "=2,3", "=3", 1)), &out) == nil {
		t.Fatal("disjoint lists accepted")
	}
}
