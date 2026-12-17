//go:build crmqa

package bitrix24

import (
	"context"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// Only QA binaries can bridge the synthetic portal between processes.
func simulatorTransport() http.RoundTripper {
	port, err := strconv.ParseUint(os.Getenv("CRM_QA_PORT"), 10, 16)
	if err != nil || port == 0 {
		return &simulator{}
	}
	return &bridge{host: "127.0.0.1:" + strconv.Itoa(int(port)), transport: http.Transport{ResponseHeaderTimeout: 2 * time.Second}}
}

type bridge struct {
	host      string
	transport http.Transport
}

func (b *bridge) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != "pilot.bitrix24.invalid" || r.URL.Scheme != "https" ||
		(!strings.HasPrefix(r.URL.Path, "/rest/api/1/srez_mock_valid_1/") &&
			!strings.HasPrefix(r.URL.Path, "/rest/api/1/srez_mock_valid_2/")) {
		return nil, context.Canceled
	}
	req := r.Clone(r.Context())
	req.URL.Scheme = "http"
	req.Host = b.host
	req.URL.Host = b.host
	return b.transport.RoundTrip(req)
}

func QAPortal() http.Handler {
	s := &simulator{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.URL.Host = "pilot.bitrix24.invalid"
		r.URL.Scheme = "https"
		res, err := s.RoundTrip(r)
		if err != nil {
			w.WriteHeader(503)
			return
		}
		defer res.Body.Close()
		w.WriteHeader(res.StatusCode)
		io.Copy(w, res.Body)
	})
}
