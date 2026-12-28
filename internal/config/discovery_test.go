package config

import (
	"os"
	"testing"
)

func TestDiscoveryAnalyticsEnabled(t *testing.T) {
	const key = "SREZ_DISCOVERY_ANALYTICS_ENABLED"
	t.Setenv(key, "")
	if err := os.Unsetenv(key); err != nil {
		t.Fatal(err)
	}
	if on, err := DiscoveryAnalyticsEnabled(); on || err != nil {
		t.Fatal(on, err)
	}
	for _, value := range []string{"", "true", "false", "TRUE", "1", " true "} {
		t.Setenv(key, value)
		on, err := DiscoveryAnalyticsEnabled()
		invalid := value != "" && value != "true" && value != "false"
		if on != (value == "true") || (err != nil) != invalid {
			t.Fatal(value, on, err)
		}
	}
}
