//go:build !crmqa

package bitrix24

import "net/http"

func simulatorTransport() http.RoundTripper { return &simulator{} }
