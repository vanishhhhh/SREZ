// Package knobs defines the editable subset of the Volta environment.
package knobs

import (
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
)

var names = []string{
	"SREZ_BRAND_PAGE_SCHEMA_MAX_WRITE",
	"SREZ_BRAND_PAGE_LOOK_WRITES",
	"SREZ_BRAND_PAGE_COLLECTION_WRITES",
	"SREZ_BRAND_PAGE_CUSTOM_SECTION_WRITES",
	"SREZ_CRM_ENABLED",
	"SREZ_CRM_WORKER_ENABLED",
	"SREZ_CRM_PILOT_BRANDS",
	"SREZ_BITRIX24_ENABLED",
	"SREZ_BITRIX24_CONNECTIONS_ENABLED",
	"SREZ_BITRIX24_PILOT_BRANDS",
	"SREZ_BITRIX24_EXPORT_QUEUE_ENABLED",
	"SREZ_PRODUCT_FILE_IMPORT_ENABLED",
	"SREZ_AUTH_ATTEMPTS",
	"SREZ_EMAIL_IP_MINUTE_LIMIT",
	"SREZ_EMAIL_IP_HOUR_LIMIT",
	"SREZ_PAYMENTS_ENABLED",
	"SREZ_PAYMENTS_RECONCILIATION_ENABLED",
	"SREZ_PAYMENTS_MODE",
}

// Normalize parses data, never shell or Compose expressions. No partial output on invalid input.
func Normalize(r io.Reader, w io.Writer) error {
	const maxSize = 16384
	raw, err := io.ReadAll(io.LimitReader(r, maxSize+1))
	if err != nil || len(raw) > maxSize {
		return fmt.Errorf("cannot read knobs (limit 16 KiB)")
	}
	values := map[string]string{}
	for i, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		name, value, ok := strings.Cut(line, "=")
		_, dup := values[name]
		if !ok || dup || !slices.Contains(names, name) {
			return fmt.Errorf("unknown, malformed or repeated setting at line %d", i+1)
		}
		values[name] = value
	}
	if err := Validate(func(k string) (string, bool) { v, ok := values[k]; return v, ok }); err != nil {
		return err
	}
	var out strings.Builder
	for _, name := range names {
		fmt.Fprintf(&out, "%s=%s\n", name, values[name])
	}
	out.WriteString("SREZ_VALIDATE_KNOBS=true\n")
	_, err = io.WriteString(w, out.String())
	return err
}

func Validate(lookup func(string) (string, bool)) error {
	v := map[string]string{}
	limits := map[string]int{"SREZ_BRAND_PAGE_SCHEMA_MAX_WRITE": 5, "SREZ_AUTH_ATTEMPTS": 100, "SREZ_EMAIL_IP_MINUTE_LIMIT": 10000, "SREZ_EMAIL_IP_HOUR_LIMIT": 10000}
	nums := map[string]int{}
	for _, name := range names {
		val, ok := lookup(name)
		if !ok {
			return fmt.Errorf("missing %s", name)
		}
		v[name] = val
		valid := val == "true" || val == "false"
		switch {
		case limits[name] > 0:
			n, err := strconv.Atoi(val)
			valid = err == nil && n > 0 && n <= limits[name] && strconv.Itoa(n) == val
			nums[name] = n
		case name == "SREZ_PAYMENTS_MODE":
			valid = val == "test"
		case name == "SREZ_CRM_PILOT_BRANDS" && val == "all":
			valid = true
		case strings.HasSuffix(name, "_PILOT_BRANDS"):
			valid = val == "" || BrandIDs(val) != nil
		}
		if !valid {
			return fmt.Errorf("invalid %s", name)
		}
	}
	if nums["SREZ_EMAIL_IP_MINUTE_LIMIT"] > nums["SREZ_EMAIL_IP_HOUR_LIMIT"] {
		return fmt.Errorf("minute limit exceeds hour limit")
	}
	on := func(name string) bool { return v["SREZ_"+name] == "true" }
	if on("PAYMENTS_ENABLED") && !on("PAYMENTS_RECONCILIATION_ENABLED") {
		return fmt.Errorf("payments require reconciliation")
	}
	if on("CRM_ENABLED") && v["SREZ_CRM_PILOT_BRANDS"] == "" {
		return fmt.Errorf("CRM requires pilot brands")
	}
	if (on("CRM_WORKER_ENABLED") || on("BITRIX24_ENABLED")) && !on("CRM_ENABLED") {
		return fmt.Errorf("worker and Bitrix24 require CRM")
	}
	if on("BITRIX24_CONNECTIONS_ENABLED") && (!on("BITRIX24_ENABLED") || v["SREZ_BITRIX24_PILOT_BRANDS"] == "") {
		return fmt.Errorf("connections require Bitrix24 and pilot brands")
	}
	if on("BITRIX24_EXPORT_QUEUE_ENABLED") {
		if !on("BITRIX24_CONNECTIONS_ENABLED") {
			return fmt.Errorf("export requires connections")
		}
		ids := BrandIDs(v["SREZ_CRM_PILOT_BRANDS"])
		for _, id := range BrandIDs(v["SREZ_BITRIX24_PILOT_BRANDS"]) {
			if v["SREZ_CRM_PILOT_BRANDS"] == "all" || slices.Contains(ids, id) {
				return nil
			}
		}
		return fmt.Errorf("export requires overlapping pilot brands")
	}
	return nil
}

func BrandIDs(value string) []int64 {
	if len(value) > 1024 {
		return nil
	}
	var brands []int64
	seen := map[int64]bool{}
	for _, part := range strings.Split(value, ",") {
		id, err := strconv.ParseInt(part, 10, 64)
		if err != nil || strings.HasPrefix(part, "+") || id <= 0 || seen[id] {
			return nil
		}
		brands = append(brands, id)
		seen[id] = true
	}
	return brands
}
