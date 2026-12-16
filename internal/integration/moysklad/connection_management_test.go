package moysklad

import (
	"bytes"
	"context"
	"encoding/base64"
	"net/http"
	"testing"

	"srez/internal/integration"
	"srez/internal/usecase"
)

type crmFixtureRepository struct{ tx *crmFixtureTx }

func (r crmFixtureRepository) WithinCRMBrand(_ context.Context, _, _ int64, fn func(usecase.CRMTx) error) error {
	return fn(r.tx)
}

type crmFixtureTx struct {
	usecase.CRMTx
	account  integration.AccountID
	envelope integration.CredentialEnvelope
}

func (t *crmFixtureTx) TakeVerificationSlot(context.Context, integration.ProviderID) error {
	return nil
}

func (t *crmFixtureTx) CreateConnection(_ context.Context, connection usecase.CRMConnection) (usecase.CRMConnection, error) {
	t.account = connection.Account
	connection.ID = 1
	connection.CredentialGeneration = 1
	return connection, nil
}

func (t *crmFixtureTx) SaveCredential(_ context.Context, _ usecase.CRMConnection, envelope integration.CredentialEnvelope) error {
	t.envelope = envelope
	return nil
}

func (t *crmFixtureTx) AuditConnection(context.Context, int64, string) error { return nil }

func TestConnectionManagementUsesMoySkladTLS(t *testing.T) {
	adapter := testAdapter(t, true, func(w http.ResponseWriter, r *http.Request) {
		if !connectionResponse(w, r, acctA) {
			t.Errorf("unexpected provider operation %q", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	registry, err := integration.NewRegistry(adapter)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := integration.ParseCredentialKeys("test", "test:"+base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	if err != nil {
		t.Fatal(err)
	}
	repo := crmFixtureRepository{tx: &crmFixtureTx{}}
	service := usecase.NewCRM(repo, registry, keys, []int64{1})
	cfg := testConfig()
	settings := usecase.CRMSettings{
		Stores: cfg.Stores, PriceType: cfg.PriceType, CurrencyID: cfg.CurrencyID, Currency: integration.RUB,
	}
	connection, err := service.Create(t.Context(), 1, 1, ProviderID, settings, integration.BearerToken(token))
	if err != nil || connection.Account != acctA || repo.tx.account != acctA || len(repo.tx.envelope.Ciphertext) == 0 {
		t.Fatalf("trusted identity or encrypted token missing: %v", err)
	}
}
