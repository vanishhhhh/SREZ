package bitrix24

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	i "srez/internal/integration"
)

const crashAfterProviderWrite = 37

// The portal lives in the parent test process. Two separate worker OS
// processes share only a synthetic checkpoint file; the portal outlives both.
func TestDealRecoveryAfterWorkerProcessExit(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, lost := range []string{"add", "productrow.replace", "update"} {
		t.Run(lost, func(t *testing.T) {
			portal := &simulator{lose: lost}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				r.URL.Scheme = "https"
				r.URL.Host = "pilot.bitrix24.invalid"
				res, err := portal.RoundTrip(r)
				if err != nil {
					w.WriteHeader(http.StatusBadGateway)
					return
				}
				defer res.Body.Close()
				w.WriteHeader(res.StatusCode)
				_, _ = io.Copy(w, res.Body)
			}))
			defer server.Close()
			journal := filepath.Join(t.TempDir(), "checkpoint.json")
			start := func() ([]byte, error) {
				cmd := exec.CommandContext(t.Context(), exe, "-test.run=^TestDealRecoveryWorkerProcessHelper$")
				cmd.Env = append(os.Environ(), "SREZ_RESTART_QA_URL="+server.URL, "SREZ_RESTART_QA_JOURNAL="+journal)
				return cmd.CombinedOutput()
			}
			out, err := start()
			var exited *exec.ExitError
			if !errors.As(err, &exited) || exited.ExitCode() != crashAfterProviderWrite {
				t.Fatalf("first worker did not exit after portal write: %v %s", err, out)
			}
			if out, err = start(); err != nil {
				t.Fatalf("restarted worker failed: %v %s", err, out)
			}
			portal.Lock()
			defer portal.Unlock()
			if len(portal.deals) != 1 || portal.deals[0].Amount != "9.99" || portal.deals[0].Stage != "C7:PREPARATION" {
				t.Fatal("restart did not reconcile one exact deal")
			}
			for _, phase := range []string{"add", "productrow.replace", "update"} {
				if portal.writes[phase] != 1 {
					t.Fatalf("%s wrote %d times", phase, portal.writes[phase])
				}
			}
		})
	}
}

func TestDealRecoveryWorkerProcessHelper(t *testing.T) {
	origin, journal := os.Getenv("SREZ_RESTART_QA_URL"), os.Getenv("SREZ_RESTART_QA_JOURNAL")
	if origin == "" && journal == "" {
		return
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil || u.Path != "" || u.Fragment != "" || u.RawQuery != "" ||
		filepath.Base(journal) != "checkpoint.json" || !filepath.IsAbs(journal) {
		t.Fatal("restart QA requires a loopback-only fake portal and its own journal")
	}
	c := &http.Transport{}
	defer c.CloseIdleConnections()
	a := &Adapter{transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		next := r.Clone(r.Context())
		next.URL.Scheme, next.URL.Host = u.Scheme, u.Host
		next.Host = u.Host
		res, err := c.RoundTrip(next)
		if err == nil && res.StatusCode == http.StatusBadGateway {
			_ = res.Body.Close()
			os.Exit(crashAfterProviderWrite)
		}
		return res, err
	})}
	p := Progress{Phase: "search"}
	if raw, err := os.ReadFile(journal); err == nil {
		if err = json.Unmarshal(raw, &p); err != nil {
			t.Fatal("invalid checkpoint", err)
		}
		if p.Phase == "search" {
			t.Fatal("checkpoint was not advanced before the earlier process exited")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	var s Snapshot
	if err := json.NewDecoder(strings.NewReader("{\"key\":\"restart:qa:1\",\"title\":\"Local fixture\",\"payment\":\"paid\",\"keyField\":\"UF_CRM_SREZ\",\"categoryId\":7,\"stageId\":\"C7:NEW\",\"totalKopecks\":999,\"items\":[{\"name\":\"Item\",\"rows\":[[1,999]]}]}")).Decode(&s); err != nil {
		t.Fatal(err)
	}
	status, err := a.Deliver(t.Context(), i.Secret("https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_1/"), s, "C7:PREPARATION", p, func(next Progress) error {
		b, err := json.Marshal(next)
		if err != nil {
			return err
		}
		return os.WriteFile(journal, b, 0o600)
	})
	if err != nil || status != "verified" {
		t.Fatalf("recovery: %s %v", status, err)
	}
}
