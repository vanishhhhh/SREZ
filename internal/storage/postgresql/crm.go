package postgresql

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"srez/internal/entities"
	"srez/internal/integration"
	"srez/internal/usecase"
)

type CRM struct{ management *Management }

func NewCRM(db *sqlx.DB) *CRM {
	return &CRM{management: NewManagement(db)}
}

func (s *CRM) WithinCRMBrand(ctx context.Context, brand, actor int64, fn func(usecase.CRMTx) error) error {
	return s.management.WithinBrand(ctx, brand, func(tx usecase.ManagementTx, _ *entities.Brand) error {
		if err := requireCRMOwner(ctx, tx, actor); err != nil {
			return err
		}
		return fn(&crmTx{managementTx: tx.(*managementTx), actor: actor})
	})
}

func requireCRMOwner(ctx context.Context, tx usecase.ManagementTx, actor int64) error {
	member, err := tx.Membership(ctx, actor)
	if err != nil {
		return err
	}
	if member == nil || member.Status() != entities.MembershipActive {
		return usecase.ErrResourceHidden
	}
	if member.Role() != entities.BrandOwner {
		return usecase.ErrForbidden
	}
	return nil
}

type crmTx struct {
	*managementTx
	actor int64
}

type crmConnectionRow struct {
	ID                   int64
	BrandID              int64 `db:"brand_id"`
	Provider             integration.ProviderID
	Account              integration.AccountID `db:"external_account_id"`
	State                string
	Stores               pq.StringArray         `db:"store_ids"`
	PriceType            integration.ExternalID `db:"price_type_id"`
	CurrencyID           integration.ExternalID `db:"currency_id"`
	Currency             integration.Currency
	LastCheckedAt        time.Time  `db:"last_checked_at"`
	LastSyncedAt         *time.Time `db:"last_synced_at"`
	LastProductCount     *int       `db:"last_product_count"`
	Diagnostic           string
	ConfigGeneration     int64 `db:"config_generation"`
	CredentialGeneration int64 `db:"credential_generation"`
}

func (r crmConnectionRow) view() usecase.CRMConnection {
	stores := make([]integration.ExternalID, len(r.Stores))
	for i, store := range r.Stores {
		stores[i] = integration.ExternalID(store)
	}
	return usecase.CRMConnection{
		ID: r.ID, BrandID: r.BrandID, Provider: r.Provider, Account: r.Account, State: r.State,
		Settings: usecase.CRMSettings{
			Stores: stores, PriceType: r.PriceType, CurrencyID: r.CurrencyID, Currency: r.Currency,
		},
		LastCheckedAt: r.LastCheckedAt, LastSyncedAt: r.LastSyncedAt, LastProductCount: r.LastProductCount, Diagnostic: r.Diagnostic,
		ConfigGeneration: r.ConfigGeneration, CredentialGeneration: r.CredentialGeneration,
	}
}

const crmConnectionSelect = `SELECT c.id,c.brand_id,c.provider,c.external_account_id::text,c.state,
    c.last_checked_at,c.diagnostic,c.config_generation,c.credential_generation,
    s.store_ids::text[],s.price_type_id::text,s.currency_id::text,s.currency,
    last.finished_at AS last_synced_at,last.product_count AS last_product_count
    FROM crm_connections c JOIN crm_provider_settings s ON (s.brand_id,s.connection_id)=(c.brand_id,c.id)
    LEFT JOIN LATERAL (
        SELECT finished_at,product_count FROM crm_snapshots
        WHERE brand_id=c.brand_id AND connection_id=c.id ORDER BY id DESC LIMIT 1
    ) last ON true`

func (t *crmTx) Connection(ctx context.Context, id int64) (usecase.CRMConnection, error) {
	var row crmConnectionRow
	err := t.tx.GetContext(ctx, &row, crmConnectionSelect+` WHERE c.brand_id=$1 AND c.id=$2 FOR UPDATE OF c`, t.brandID, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = usecase.ErrResourceHidden
	}
	return row.view(), err
}

func (t *crmTx) Connections(ctx context.Context, after int64) ([]usecase.CRMConnection, error) {
	var rows []crmConnectionRow
	err := t.tx.SelectContext(ctx, &rows, crmConnectionSelect+` WHERE c.brand_id=$1 AND c.id>$2 ORDER BY c.id LIMIT 50`, t.brandID, after)
	result := make([]usecase.CRMConnection, 0, len(rows))
	for _, row := range rows {
		result = append(result, row.view())
	}
	return result, err
}

func (t *crmTx) TakeVerificationSlot(ctx context.Context) error {
	var brand int64
	err := t.tx.GetContext(ctx, &brand, `
        INSERT INTO crm_verification_limits (brand_id,available_at)
        VALUES ($1,clock_timestamp()+INTERVAL '20 seconds')
        ON CONFLICT (brand_id) DO UPDATE SET available_at=clock_timestamp()+INTERVAL '20 seconds'
        WHERE crm_verification_limits.available_at<=clock_timestamp()
        RETURNING brand_id`, t.brandID)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.ErrCRMRateLimited
	}
	return err
}

func (t *crmTx) Credential(ctx context.Context, c usecase.CRMConnection) (integration.CredentialEnvelope, error) {
	var envelope integration.CredentialEnvelope
	err := t.tx.GetContext(ctx, &envelope, `SELECT envelope_version,algorithm,key_id,nonce,ciphertext
        FROM crm_credentials WHERE brand_id=$1 AND connection_id=$2 AND provider=$3 AND generation=$4`,
		t.brandID, c.ID, c.Provider, c.CredentialGeneration)
	if errors.Is(err, sql.ErrNoRows) {
		err = integration.ErrCredentialUnavailable
	}
	return envelope, err
}

func (t *crmTx) CreateConnection(ctx context.Context, c usecase.CRMConnection) (usecase.CRMConnection, error) {
	err := t.tx.GetContext(ctx, &c.ID, `INSERT INTO crm_connections (brand_id,provider,external_account_id,state,diagnostic)
        SELECT $1,$2,$3,'active','ok'
        WHERE (SELECT count(*) FROM crm_connections WHERE brand_id=$1 AND state<>'revoked') < 20
        RETURNING id`, t.brandID, c.Provider, c.Account)
	if errors.Is(err, sql.ErrNoRows) {
		return usecase.CRMConnection{}, usecase.ErrConflict
	}
	if err != nil {
		return usecase.CRMConnection{}, err
	}
	settings := c.Settings
	_, err = t.tx.ExecContext(ctx, `INSERT INTO crm_provider_settings
        (brand_id,connection_id,store_ids,price_type_id,currency_id,currency) VALUES ($1,$2,$3,$4,$5,$6)`,
		t.brandID, c.ID, pq.Array(settings.Stores), settings.PriceType, settings.CurrencyID, settings.Currency)
	if err != nil {
		return usecase.CRMConnection{}, err
	}
	return t.Connection(ctx, c.ID)
}

func (t *crmTx) SaveCredential(ctx context.Context, c usecase.CRMConnection, e integration.CredentialEnvelope) error {
	var keyID string
	err := t.tx.GetContext(ctx, &keyID, `INSERT INTO crm_key_usage (key_id,encrypted_count) VALUES ($1,1)
        ON CONFLICT (key_id) DO UPDATE SET encrypted_count=crm_key_usage.encrypted_count+1
        WHERE crm_key_usage.encrypted_count<1000000 RETURNING key_id`, e.KeyID)
	if errors.Is(err, sql.ErrNoRows) {
		return integration.ErrCredentialUnavailable
	}
	if err != nil {
		return err
	}
	_, err = t.tx.ExecContext(ctx, `INSERT INTO crm_credentials
        (brand_id,connection_id,provider,generation,envelope_version,algorithm,key_id,nonce,ciphertext)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (brand_id,connection_id) DO UPDATE
        SET generation=EXCLUDED.generation,envelope_version=EXCLUDED.envelope_version,algorithm=EXCLUDED.algorithm,
          key_id=EXCLUDED.key_id,nonce=EXCLUDED.nonce,ciphertext=EXCLUDED.ciphertext`,
		t.brandID, c.ID, c.Provider, c.CredentialGeneration, e.Version, e.Algorithm, e.KeyID, e.Nonce, e.Ciphertext)
	return err
}

func (t *crmTx) UpdateConnection(ctx context.Context, c usecase.CRMConnection, event string) (usecase.CRMConnection, error) {
	// c describes the target. Match its exact predecessor before changing any
	// settings, credentials or jobs, even if a caller retained an older view.
	config, credential := c.ConfigGeneration, c.CredentialGeneration
	target := usecase.CRMActive
	switch event {
	case "checked":
	case "settings_changed":
		config--
	case "credentials_replaced":
		credential--
	case usecase.CRMDisabled:
		target = event
		config--
	case usecase.CRMRevoked:
		target = event
		config--
		credential--
	default:
		return usecase.CRMConnection{}, usecase.ErrConflict
	}
	if c.State != target {
		return usecase.CRMConnection{}, usecase.ErrConflict
	}
	result, err := t.tx.ExecContext(ctx, `UPDATE crm_connections SET state=$3,config_generation=$4,credential_generation=$5,
        diagnostic=$6,last_checked_at=CASE WHEN $7 IN ('disabled','revoked') THEN last_checked_at ELSE clock_timestamp() END
        WHERE brand_id=$1 AND id=$2 AND (state='active' OR (state='disabled' AND $7='revoked'))
          AND config_generation=$8 AND credential_generation=$9 AND last_checked_at=$10
          AND provider=$11 AND external_account_id=$12`,
		t.brandID, c.ID, target, c.ConfigGeneration, c.CredentialGeneration, c.Diagnostic, event,
		config, credential, c.LastCheckedAt, c.Provider, c.Account)
	if err != nil {
		return usecase.CRMConnection{}, err
	}
	if n, err := result.RowsAffected(); err != nil {
		return usecase.CRMConnection{}, err
	} else if n != 1 {
		return usecase.CRMConnection{}, usecase.ErrConflict
	}
	if event == "settings_changed" {
		_, err = t.tx.ExecContext(ctx, `UPDATE crm_provider_settings SET store_ids=$3,price_type_id=$4,currency_id=$5,currency=$6
            WHERE brand_id=$1 AND connection_id=$2`,
			t.brandID, c.ID, pq.Array(c.Settings.Stores), c.Settings.PriceType, c.Settings.CurrencyID, c.Settings.Currency)
		if err != nil {
			return usecase.CRMConnection{}, err
		}
	}
	if event != "checked" {
		_, err = t.tx.ExecContext(ctx, `UPDATE crm_jobs SET state='cancelled',lease_owner=NULL,lease_until=NULL,finished_at=clock_timestamp()
            WHERE brand_id=$1 AND connection_id=$2 AND state IN ('pending','retrying','running')`, t.brandID, c.ID)
		if err != nil {
			return usecase.CRMConnection{}, err
		}
		_, err = t.tx.ExecContext(ctx, `UPDATE crm_snapshots SET archived_at=clock_timestamp()
            WHERE brand_id=$1 AND connection_id=$2 AND archived_at IS NULL`, t.brandID, c.ID)
		if err != nil {
			return usecase.CRMConnection{}, err
		}
	}
	if event == "revoked" {
		_, err = t.tx.ExecContext(ctx, `DELETE FROM crm_credentials WHERE brand_id=$1 AND connection_id=$2`, t.brandID, c.ID)
		if err != nil {
			return usecase.CRMConnection{}, err
		}
	}
	if err = t.AuditConnection(ctx, c.ID, event); err != nil {
		return usecase.CRMConnection{}, err
	}
	return t.Connection(ctx, c.ID)
}

func (t *crmTx) AuditConnection(ctx context.Context, connection int64, event string) error {
	_, err := t.tx.ExecContext(ctx, `INSERT INTO crm_audit_events (brand_id,connection_id,actor_id,event)
        VALUES ($1,$2,$3,$4)`, t.brandID, connection, t.actor, event)
	return err
}
