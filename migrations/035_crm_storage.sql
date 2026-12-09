CREATE TABLE crm_connections (
    brand_id BIGINT NOT NULL REFERENCES brands (id) ON DELETE RESTRICT,
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    provider TEXT NOT NULL CHECK (provider = 'moysklad'),
    external_account_id UUID NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'disabled', 'revoked')),
    config_generation BIGINT NOT NULL DEFAULT 1 CHECK (config_generation > 0),
    credential_generation BIGINT NOT NULL DEFAULT 1 CHECK (credential_generation > 0),
    last_checked_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    diagnostic TEXT NOT NULL CHECK (diagnostic IN (
        'ok', 'invalid_config', 'invalid_credentials', 'permission_denied', 'rate_limited',
        'provider_unavailable', 'request_timeout', 'invalid_response', 'unsupported_currency',
        'account_mismatch', 'resource_limit_exceeded', 'resource_not_found', 'request_rejected',
        'credential_unavailable', 'disabled', 'revoked'
    )),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (brand_id, id),
    UNIQUE (brand_id, id, provider, credential_generation)
);
CREATE UNIQUE INDEX crm_connections_live_account
    ON crm_connections (brand_id, provider, external_account_id) WHERE state <> 'revoked';

CREATE TABLE crm_provider_settings (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    store_ids UUID[] NOT NULL CHECK (
        array_ndims(store_ids) = 1 AND cardinality(store_ids) BETWEEN 1 AND 20
        AND array_position(store_ids, NULL) IS NULL
    ),
    price_type_id UUID NOT NULL,
    currency_id UUID NOT NULL,
    currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency = 'RUB'),
    PRIMARY KEY (brand_id, connection_id),
    FOREIGN KEY (brand_id, connection_id) REFERENCES crm_connections (brand_id, id) ON DELETE RESTRICT
);

CREATE TABLE crm_credentials (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    provider TEXT NOT NULL,
    generation BIGINT NOT NULL CHECK (generation > 0),
    envelope_version SMALLINT NOT NULL CHECK (envelope_version = 1),
    algorithm TEXT NOT NULL CHECK (algorithm = 'AES-256-GCM'),
    key_id TEXT NOT NULL CHECK (key_id ~ '^[A-Za-z0-9_-]{1,32}$'),
    nonce BYTEA NOT NULL CHECK (octet_length(nonce) = 12),
    ciphertext BYTEA NOT NULL CHECK (octet_length(ciphertext) BETWEEN 32 AND 2064),
    PRIMARY KEY (brand_id, connection_id),
    FOREIGN KEY (brand_id, connection_id, provider, generation)
        REFERENCES crm_connections (brand_id, id, provider, credential_generation) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE crm_verification_limits (
    brand_id BIGINT PRIMARY KEY REFERENCES brands (id) ON DELETE CASCADE,
    available_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE crm_external_ids (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('product', 'variant', 'standalone')),
    external_id TEXT NOT NULL CHECK (octet_length(external_id) BETWEEN 1 AND 255),
    product_id BIGINT NOT NULL,
    color_id BIGINT,
    variant_id BIGINT,
    PRIMARY KEY (brand_id, connection_id, kind, external_id),
    CHECK ((kind = 'product' AND color_id IS NULL AND variant_id IS NULL)
        OR (kind IN ('variant', 'standalone') AND color_id IS NOT NULL AND variant_id IS NOT NULL)),
    FOREIGN KEY (brand_id, connection_id) REFERENCES crm_connections (brand_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (product_id, brand_id) REFERENCES products (id, brand_id) ON DELETE CASCADE,
    FOREIGN KEY (color_id, product_id) REFERENCES product_colors (id, product_id) ON DELETE CASCADE,
    FOREIGN KEY (variant_id, color_id) REFERENCES product_variants (id, product_color_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX crm_external_ids_product ON crm_external_ids (brand_id, connection_id, product_id)
    WHERE kind = 'product';
CREATE UNIQUE INDEX crm_external_ids_variant ON crm_external_ids (brand_id, connection_id, variant_id)
    WHERE variant_id IS NOT NULL;
CREATE INDEX crm_external_ids_catalog_product ON crm_external_ids (product_id, brand_id);
CREATE INDEX crm_external_ids_catalog_color ON crm_external_ids (color_id, product_id);
CREATE INDEX crm_external_ids_catalog_variant ON crm_external_ids (variant_id, color_id);

CREATE TABLE crm_jobs (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    requested_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    operation TEXT NOT NULL CHECK (operation = 'preview'),
    idempotency_key TEXT NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{1,128}$'),
    request_hash BYTEA NOT NULL CHECK (octet_length(request_hash) = 32),
    config_generation BIGINT NOT NULL CHECK (config_generation > 0),
    credential_generation BIGINT NOT NULL CHECK (credential_generation > 0),
    state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'running', 'retrying', 'succeeded', 'failed', 'cancelled')),
    available_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deadline_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp() + INTERVAL '1 hour'),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
    fence BIGINT NOT NULL DEFAULT 0 CHECK (fence >= 0),
    lease_owner TEXT CHECK (lease_owner ~ '^[A-Za-z0-9._:-]{1,128}$'),
    lease_until TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    PRIMARY KEY (brand_id, connection_id, id),
    UNIQUE (brand_id, connection_id, operation, idempotency_key),
    UNIQUE (brand_id, connection_id, id, config_generation, credential_generation, state),
    FOREIGN KEY (brand_id, connection_id) REFERENCES crm_connections (brand_id, id) ON DELETE RESTRICT,
    CHECK (attempts BETWEEN 0 AND max_attempts),
    CHECK (deadline_at >= created_at),
    CHECK ((state = 'running') = (lease_owner IS NOT NULL AND lease_until IS NOT NULL)),
    CHECK ((lease_owner IS NULL) = (lease_until IS NULL)),
    CHECK ((state IN ('succeeded', 'failed', 'cancelled')) = (finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX crm_jobs_one_active ON crm_jobs (brand_id, connection_id)
    WHERE state IN ('pending', 'running', 'retrying');
CREATE INDEX crm_jobs_claim ON crm_jobs (available_at, id) WHERE state IN ('pending', 'retrying');
CREATE INDEX crm_jobs_expired_lease ON crm_jobs (lease_until, id) WHERE state = 'running';
CREATE INDEX crm_jobs_expired_deadline ON crm_jobs (deadline_at, id)
    WHERE state IN ('pending', 'retrying');

CREATE TABLE crm_snapshots (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    job_id BIGINT NOT NULL,
    job_state TEXT GENERATED ALWAYS AS ('succeeded'::text) STORED,
    config_generation BIGINT NOT NULL CHECK (config_generation > 0),
    credential_generation BIGINT NOT NULL CHECK (credential_generation > 0),
    contract_version INTEGER NOT NULL CHECK (contract_version > 0),
    adapter_version TEXT NOT NULL CHECK (octet_length(adapter_version) BETWEEN 1 AND 64),
    store_ids UUID[] NOT NULL CHECK (cardinality(store_ids) BETWEEN 1 AND 20),
    price_type_id UUID NOT NULL,
    currency_id UUID NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    finished_at TIMESTAMPTZ NOT NULL CHECK (finished_at >= started_at),
    archived_at TIMESTAMPTZ,
    PRIMARY KEY (brand_id, connection_id, id),
    UNIQUE (brand_id, connection_id, job_id),
    FOREIGN KEY (brand_id, connection_id, job_id, config_generation, credential_generation, job_state)
        REFERENCES crm_jobs (brand_id, connection_id, id, config_generation, credential_generation, state) ON DELETE RESTRICT
);
CREATE INDEX crm_snapshots_current ON crm_snapshots (brand_id, connection_id, finished_at DESC, id DESC)
    WHERE archived_at IS NULL;

CREATE TABLE crm_observations (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    snapshot_id BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('product', 'variant', 'standalone', 'stock')),
    external_id TEXT NOT NULL CHECK (octet_length(external_id) BETWEEN 1 AND 255),
    store_id TEXT NOT NULL DEFAULT '' CHECK (octet_length(store_id) <= 255),
    parent_external_id TEXT CHECK (octet_length(parent_external_id) BETWEEN 1 AND 255),
    offer_kind TEXT CHECK (offer_kind IN ('variant', 'standalone')),
    name TEXT CHECK (octet_length(name) <= 1024),
    sku TEXT CHECK (octet_length(sku) <= 1024),
    description TEXT CHECK (octet_length(description) <= 32768),
    color TEXT CHECK (octet_length(color) <= 1024),
    size TEXT CHECK (octet_length(size) <= 1024),
    archived BOOLEAN,
    provider_updated_at TIMESTAMPTZ,
    observed_at TIMESTAMPTZ NOT NULL,
    price_minor BIGINT CHECK (price_minor >= 0),
    price_state TEXT CHECK (price_state IN ('observed', 'missing', 'invalid', 'unsupported_currency')),
    price_origin TEXT CHECK (price_origin IN ('product', 'unknown')),
    quantity NUMERIC CHECK (scale(quantity) <= 18 AND abs(quantity) < 1000000000000000000),
    quantity_kind TEXT CHECK (quantity_kind = 'free_stock'),
    stock_state TEXT CHECK (stock_state IN ('observed', 'missing', 'unavailable', 'unallocated', 'negative')),
    PRIMARY KEY (brand_id, connection_id, snapshot_id, kind, external_id, store_id),
    FOREIGN KEY (brand_id, connection_id, snapshot_id)
        REFERENCES crm_snapshots (brand_id, connection_id, id) ON DELETE CASCADE,
    CHECK ((kind IN ('variant', 'standalone')) = (parent_external_id IS NOT NULL)),
    CHECK ((kind = 'stock') = (store_id <> '' AND offer_kind IS NOT NULL
        AND quantity_kind IS NOT NULL AND stock_state IS NOT NULL)),
    CHECK (kind = 'stock' OR (offer_kind IS NULL AND quantity_kind IS NULL
        AND quantity IS NULL AND stock_state IS NULL)),
    CHECK (kind <> 'stock' OR (price_minor IS NULL AND price_state IS NULL AND price_origin IS NULL)),
    CHECK ((price_state IS NOT DISTINCT FROM 'observed') = (price_minor IS NOT NULL))
);

CREATE TABLE crm_observation_attributes (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    snapshot_id BIGINT NOT NULL,
    offer_kind TEXT NOT NULL CHECK (offer_kind IN ('variant', 'standalone')),
    external_id TEXT NOT NULL,
    store_id TEXT GENERATED ALWAYS AS (''::text) STORED,
    position SMALLINT NOT NULL CHECK (position BETWEEN 0 AND 63),
    attribute_id TEXT NOT NULL CHECK (octet_length(attribute_id) BETWEEN 1 AND 255),
    name TEXT NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 1024),
    value TEXT NOT NULL CHECK (octet_length(value) <= 1024),
    PRIMARY KEY (brand_id, connection_id, snapshot_id, offer_kind, external_id, position),
    FOREIGN KEY (brand_id, connection_id, snapshot_id, offer_kind, external_id, store_id)
        REFERENCES crm_observations (brand_id, connection_id, snapshot_id, kind, external_id, store_id) ON DELETE CASCADE
);

CREATE TABLE crm_audit_events (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    actor_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    job_id BIGINT,
    event TEXT NOT NULL CHECK (event IN (
        'created', 'checked', 'settings_changed', 'credentials_replaced', 'disabled', 'revoked',
        'job_pending', 'job_running', 'job_retrying', 'job_succeeded', 'job_failed', 'job_cancelled'
    )),
    happened_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (brand_id, connection_id, id),
    FOREIGN KEY (brand_id, connection_id) REFERENCES crm_connections (brand_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (brand_id, connection_id, job_id) REFERENCES crm_jobs (brand_id, connection_id, id) ON DELETE RESTRICT,
    CHECK ((job_id IS NOT NULL) = (event IN ('job_pending', 'job_running', 'job_retrying', 'job_succeeded', 'job_failed', 'job_cancelled')))
);

CREATE TABLE crm_key_usage (
    key_id TEXT PRIMARY KEY CHECK (key_id ~ '^[A-Za-z0-9_-]{1,32}$'),
    encrypted_count BIGINT NOT NULL CHECK (encrypted_count BETWEEN 1 AND 1000000)
);

CREATE FUNCTION reject_crm_audit_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'CRM audit events are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER crm_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON crm_audit_events FOR EACH STATEMENT EXECUTE FUNCTION reject_crm_audit_rewrite();

CREATE FUNCTION audit_crm_job_state() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF NEW.state IN ('pending', 'running', 'retrying', 'succeeded', 'failed', 'cancelled')
        AND (TG_OP = 'INSERT' OR OLD.state IS DISTINCT FROM NEW.state) THEN
        INSERT INTO crm_audit_events (brand_id, connection_id, actor_id, job_id, event)
        VALUES (NEW.brand_id, NEW.connection_id, NEW.requested_by, NEW.id, 'job_' || NEW.state);
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER crm_jobs_audit_state AFTER INSERT OR UPDATE OF state ON crm_jobs
    FOR EACH ROW EXECUTE FUNCTION audit_crm_job_state();
