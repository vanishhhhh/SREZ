package config

import (
	"fmt"
	"os"
)

func DiscoveryAnalyticsEnabled() (bool, error) {
	switch os.Getenv("SREZ_DISCOVERY_ANALYTICS_ENABLED") {
	case "", "false":
		return false, nil
	case "true":
		return true, nil
	default:
		return false, fmt.Errorf("SREZ_DISCOVERY_ANALYTICS_ENABLED must be true or false")
	}
}
