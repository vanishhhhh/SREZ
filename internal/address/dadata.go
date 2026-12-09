package address

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"srez/internal/usecase"
)

const endpoint = "https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address"

type DaData struct {
	token  string
	client *http.Client
}

func NewDaData(token string) *DaData {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxConnsPerHost = 4
	transport.MaxIdleConnsPerHost = 4
	return &DaData{token: token, client: &http.Client{
		Transport:     transport,
		Timeout:       time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (d *DaData) Suggest(ctx context.Context, query string, locality *usecase.Locality) ([]usecase.AddressHint, error) {
	from, to := "city", "settlement"
	location := map[string]string{"country_iso_code": "RU"}
	if locality != nil {
		from, to = "street", "street"
		location[locality.Level+"_fias_id"] = locality.ID
	}
	payload, err := json.Marshal(map[string]any{
		"query": query, "count": 8, "locations": []map[string]string{location},
		"from_bound": map[string]string{"value": from}, "to_bound": map[string]string{"value": to},
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Token "+d.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	res, err := d.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New("suggestion provider rejected request")
	}
	const maxResponse = 256 * 1024
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil || len(raw) > maxResponse {
		return nil, errors.New("suggestion response exceeded limit or failed")
	}
	var body struct {
		Suggestions []struct {
			Data struct {
				Country      string `json:"country_iso_code"`
				City         string `json:"city_with_type"`
				CityID       string `json:"city_fias_id"`
				Settlement   string `json:"settlement_with_type"`
				SettlementID string `json:"settlement_fias_id"`
				Region       string `json:"region_with_type"`
				Street       string `json:"street_with_type"`
			} `json:"data"`
		} `json:"suggestions"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return nil, errors.New("invalid suggestion response")
	}
	result := make([]usecase.AddressHint, 0, 8)
	for _, item := range body.Suggestions {
		if len(result) == 8 {
			break
		}
		data := item.Data
		if data.Country != "RU" {
			continue
		}
		if locality != nil {
			id := data.CityID
			if locality.Level == "settlement" {
				id = data.SettlementID
			}
			if strings.ToLower(id) != locality.ID || data.Street == "" || len(data.Street) > 480 {
				continue
			}
			result = append(result, usecase.AddressHint{Label: data.Street, Street: data.Street, Locality: *locality})
			continue
		}
		city, id, level := data.City, data.CityID, "city"
		if data.Settlement != "" {
			city, id, level = data.Settlement, data.SettlementID, "settlement"
		}
		if city == "" || len(city) > 480 || len(data.Region) > 480 {
			continue
		}
		label := city
		if data.Region != "" && data.Region != city {
			label = city + ", " + data.Region
		}
		result = append(result, usecase.AddressHint{Label: label, City: city, Region: data.Region, Locality: usecase.Locality{ID: strings.ToLower(id), Level: level}})
	}
	return result, nil
}
