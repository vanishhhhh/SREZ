package usecase

import (
	"strings"
	"testing"
)

func TestNormalizeBrandSearch(t *testing.T) {
	for raw, want := range map[string]string{
		"\uFEFFМир\uFEFF":                 "\uFEFFМир\uFEFF",
		"\u0085Мир\u00A0\u202FVale\u0085": "Мир Vale",
		"A\uFEFFB":                        "A\uFEFFB",
		"\u00A0\u202F\u0085":              "",
		"Мир\t %_":                        "Мир %_",
		"":                                "", "  \t ": "", "  Мир\u00a0  Vale ": "Мир Vale", "%_": "%_", strings.Repeat("Я", 100): strings.Repeat("Я", 100)} {
		if got, ok := NormalizeBrandSearch(raw); !ok || got != want {
			t.Errorf("%q => %q, %t", raw, got, ok)
		}
	}
	for _, raw := range []string{strings.Repeat("Я", 101), "\x00", "\xff"} {
		if _, ok := NormalizeBrandSearch(raw); ok {
			t.Error("accepted invalid query")
		}
	}
}
