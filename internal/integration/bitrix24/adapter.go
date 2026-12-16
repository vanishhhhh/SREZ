// Package bitrix24 supports the local simulator and an explicitly bound REST 3.0 client.
package bitrix24

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	i "srez/internal/integration"
)

type Adapter struct {
	transport http.RoundTripper
	host      string
}

func NewSimulator() *Adapter            { return &Adapter{transport: simulatorTransport()} }
func (*Adapter) Provider() i.ProviderID { return i.Bitrix24 }

var field = regexp.MustCompile(`^UF_CRM_[A-Z0-9_]{1,100}$`)

type item struct {
	ID         *int64   `json:"id"`
	Category   *int64   `json:"categoryId"`
	Stage      string   `json:"stageId"`
	Name       string   `json:"name"`
	Type       string   `json:"type"`
	Editable   bool     `json:"editable"`
	Filterable bool     `json:"filterable"`
	Required   []string `json:"requiredGroups"`
	Multiple   bool     `json:"multiple"`
}

func failure(code i.ErrorCode) error { return &i.Error{Code: code} }

func rateLimit(header http.Header, now time.Time) *i.Error {
	delay := time.Minute
	value := header.Get("Retry-After")
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		delay = time.Duration(seconds) * time.Second
	} else if until, err := http.ParseTime(value); err == nil {
		delay = max(0, until.Sub(now))
	}
	return &i.Error{Code: i.RateLimited, RetryAfter: min(delay, i.MaxProviderCooldown)}
}

type pagination struct {
	Limit int `json:"limit"`
	Page  int `json:"page"`
}

func listPages[T any](ctx context.Context, a *Adapter, c i.Credentials, method string, params map[string]any, maxItems int) ([]T, error) {
	var all []T
	const size = 50
	for page := 1; ; page++ {
		if method != "field.list" {
			params["pagination"] = pagination{size, page}
		}
		var result struct{ Items []T }
		if err := a.post(ctx, c, method, params, "", &result); err != nil {
			return nil, err
		}
		if result.Items == nil || method != "field.list" && len(result.Items) > size {
			return nil, failure(i.InvalidResponse)
		}
		all = append(all, result.Items...)
		if len(all) > maxItems {
			return nil, failure(i.ResourceLimitExceeded)
		}
		if method == "field.list" || len(result.Items) < size {
			return all, nil
		}
	}
}

func (a *Adapter) Discover(ctx context.Context, cred i.Credentials) (i.ConnectionOptions, error) {
	opts, _, err := a.discover(ctx, cred)
	return opts, err
}

func (a *Adapter) discover(ctx context.Context, cred i.Credentials) (i.ConnectionOptions, map[string]item, error) {
	var empty i.ConnectionOptions
	_, token, err := a.endpoint(cred)
	if err != nil {
		return empty, nil, err
	}
	fields, err := listPages[item](ctx, a, cred, "field.list", map[string]any{"select": []string{"name", "type", "multiple", "editable", "filterable", "requiredGroups"}}, 2048)
	if err != nil {
		return empty, nil, err
	}
	opts := i.ConnectionOptions{VerifiedDomain: a.host}
	if a.host == "" {
		opts.VerifiedDomain = simulatorHost
	}
	info := make(map[string]item, len(fields))
	for _, f := range fields {
		if f.Name == "" || info[f.Name].Name != "" || strings.Contains(f.Name, token) {
			return empty, nil, failure(i.InvalidResponse)
		}
		info[f.Name] = f
		if field.MatchString(f.Name) && f.Type == "string" && f.Editable && !f.Multiple && f.Filterable {
			opts.Fields = append(opts.Fields, f.Name)
		}
	}
	for _, name := range []string{"title", "categoryId", "stageId", "currencyId"} {
		if !info[name].Editable || info[name].Multiple {
			return empty, nil, failure(i.PermissionDenied)
		}
	}
	if len(opts.Fields) == 0 {
		return empty, nil, failure(i.PermissionDenied)
	}
	cats, err := listPages[item](ctx, a, cred, "category.list", map[string]any{}, 100)
	if err != nil {
		return empty, nil, err
	}
	seen := map[int64]bool{}
	for _, cat := range cats {
		if cat.ID == nil || *cat.ID < 0 || seen[*cat.ID] || cat.Name == "" || strings.Contains(cat.Name, token) {
			return empty, nil, failure(i.InvalidResponse)
		}
		seen[*cat.ID] = true
		stages, err := listPages[item](ctx, a, cred, "category.stage.list", map[string]any{"filter": []any{"categoryId", "=", *cat.ID}}, 500)
		if err != nil {
			return empty, nil, err
		}
		funnel := i.Funnel{ID: *cat.ID, Name: cat.Name}
		stageIDs := map[string]bool{}
		for _, s := range stages {
			if s.Category == nil || *s.Category != *cat.ID || s.Stage == "" || stageIDs[s.Stage] || s.Name == "" || strings.Contains(s.Stage+s.Name, token) {
				return empty, nil, failure(i.InvalidResponse)
			}
			stageIDs[s.Stage] = true
			funnel.Stages = append(funnel.Stages, i.PortalStage{ID: s.Stage, Name: s.Name})
		}
		if len(funnel.Stages) > 0 {
			opts.Funnels = append(opts.Funnels, funnel)
		}
	}
	if len(opts.Funnels) == 0 {
		return empty, nil, failure(i.ResourceNotFound)
	}
	return opts, info, nil
}

func (a *Adapter) CheckConnection(ctx context.Context, cfg i.ConnectionConfig, cred i.Credentials) (i.ConnectionIdentity, error) {
	var empty i.ConnectionIdentity
	p := cfg.Portal
	if p == nil || p.Category == nil || p.Responsible < 0 || !field.MatchString(p.KeyField) {
		return empty, failure(i.InvalidConfig)
	}
	opts, err := a.Discover(ctx, cred)
	if err != nil {
		return empty, err
	}
	for _, f := range opts.Funnels {
		if f.ID != *p.Category {
			continue
		}
		for _, s := range f.Stages {
			if s.ID != p.Stage {
				continue
			}
			for _, k := range opts.Fields {
				if k == p.KeyField {
					return i.ConnectionIdentity{Provider: i.Bitrix24, VerifiedDomain: opts.VerifiedDomain}, nil
				}
			}
		}
	}
	return empty, failure(i.InvalidConfig)
}
