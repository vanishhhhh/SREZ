package payments

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const yooAPI = "https://api.yookassa.ru/v3"

var providerID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
var decimal = regexp.MustCompile(`^(0|[1-9][0-9]{0,16})\.[0-9]{2}$`)

type YooKassa struct {
	shop, key string
	client    *http.Client
	base      string
}

func NewYooKassa(shop, key string) *YooKassa {
	return &YooKassa{shop: shop, key: key, base: yooAPI, client: &http.Client{
		Timeout:       12 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

type amount struct {
	Value    string `json:"value"`
	Currency string `json:"currency"`
}

func rub(n int64) amount {
	return amount{fmt.Sprintf("%d.%02d", n/100, n%100), "RUB"}
}
func (a amount) kopecks() (int64, error) {
	if a.Currency != "RUB" || !decimal.MatchString(a.Value) {
		return 0, ErrProvider
	}
	n, err := strconv.ParseInt(strings.Replace(a.Value, ".", "", 1), 10, 64)
	if err != nil || n <= 0 {
		return 0, ErrProvider
	}
	return n, nil
}

func (y *YooKassa) request(ctx context.Context, method, path, key string, input, out any) error {
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return ErrProvider
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, y.base+path, body)
	if err != nil {
		return ErrProvider
	}
	req.SetBasicAuth(y.shop, y.key)
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotence-Key", key)
	}
	res, err := y.client.Do(req)
	if err != nil {
		return ErrProvider
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		return ErrProvider
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 256*1024+1))
	if err != nil || len(data) > 256*1024 || json.Unmarshal(data, out) != nil {
		return ErrProvider
	}
	return nil
}

type yooPayment struct {
	CapturedAt   string            `json:"captured_at"`
	ID           string            `json:"id"`
	Status       string            `json:"status"`
	Amount       amount            `json:"amount"`
	Test         bool              `json:"test"`
	Paid         bool              `json:"paid"`
	Metadata     map[string]string `json:"metadata"`
	Confirmation struct {
		URL string `json:"confirmation_url"`
	} `json:"confirmation"`
	Recipient struct {
		Account string `json:"account_id"`
	} `json:"recipient"`
}

func confirmationURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" || u.Port() != "" {
		return false
	}
	switch u.Hostname() {
	case "yoomoney.ru", "yookassa.ru", "checkout.yookassa.ru":
		return true
	default:
		return false
	}
}
func (y *YooKassa) readPayment(ctx context.Context, method, path, key string, input any) (ProviderPayment, error) {
	var p yooPayment
	if err := y.request(ctx, method, path, key, input, &p); err != nil {
		return ProviderPayment{}, err
	}
	n, err := p.Amount.kopecks()
	if err != nil || !providerID.MatchString(p.ID) || !p.Test || p.Recipient.Account != y.shop {
		return ProviderPayment{}, ErrProvider
	}
	switch p.Status {
	case "pending", "waiting_for_capture", "canceled":
	case "succeeded":
		if !p.Paid {
			return ProviderPayment{}, ErrProvider
		}
	default:
		return ProviderPayment{}, ErrProvider
	}
	if p.Confirmation.URL != "" && !confirmationURL(p.Confirmation.URL) {
		return ProviderPayment{}, ErrProvider
	}
	capturedAt, _ := time.Parse(time.RFC3339Nano, p.CapturedAt)
	return ProviderPayment{CapturedAt: capturedAt, ID: p.ID, AttemptID: p.Metadata["srez_attempt"], OrderID: p.Metadata["srez_order"], ShopID: p.Recipient.Account, Status: p.Status, Redirect: p.Confirmation.URL, Amount: n, Test: p.Test}, nil
}

func (y *YooKassa) Create(ctx context.Context, a Attempt) (ProviderPayment, error) {
	return y.readPayment(ctx, http.MethodPost, "/payments", a.ID, map[string]any{
		"amount": rub(a.Amount), "capture": true,
		"confirmation": map[string]string{"type": "redirect", "return_url": a.ReturnURL},
		"metadata":     map[string]string{"srez_attempt": a.ID, "srez_order": strconv.FormatInt(a.OrderID, 10)},
	})
}
func (y *YooKassa) Payment(ctx context.Context, id string) (ProviderPayment, error) {
	if !providerID.MatchString(id) {
		return ProviderPayment{}, ErrProvider
	}
	return y.readPayment(ctx, http.MethodGet, "/payments/"+id, "", nil)
}
func (y *YooKassa) Cancel(ctx context.Context, id, key string) (ProviderPayment, error) {
	if !providerID.MatchString(id) {
		return ProviderPayment{}, ErrProvider
	}
	return y.readPayment(ctx, http.MethodPost, "/payments/"+id+"/cancel", key, struct{}{})
}

type yooRefund struct {
	ID        string `json:"id"`
	PaymentID string `json:"payment_id"`
	Status    string `json:"status"`
	Amount    amount `json:"amount"`
}

func (y *YooKassa) readRefund(ctx context.Context, method, path, key string, input any) (ProviderRefund, error) {
	var r yooRefund
	if err := y.request(ctx, method, path, key, input, &r); err != nil {
		return ProviderRefund{}, err
	}
	n, err := r.Amount.kopecks()
	if err != nil || !providerID.MatchString(r.ID) || !providerID.MatchString(r.PaymentID) {
		return ProviderRefund{}, ErrProvider
	}
	switch r.Status {
	case "pending", "succeeded", "canceled":
	default:
		return ProviderRefund{}, ErrProvider
	}
	return ProviderRefund{r.ID, r.PaymentID, r.Status, n}, nil
}
func (y *YooKassa) CreateRefund(ctx context.Context, r Refund) (ProviderRefund, error) {
	return y.readRefund(ctx, http.MethodPost, "/refunds", r.ID, map[string]any{"amount": rub(r.Amount), "payment_id": r.ProviderPaymentID})
}
func (y *YooKassa) Refund(ctx context.Context, id string) (ProviderRefund, error) {
	if !providerID.MatchString(id) {
		return ProviderRefund{}, ErrProvider
	}
	return y.readRefund(ctx, http.MethodGet, "/refunds/"+id, "", nil)
}
