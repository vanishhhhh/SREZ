ALTER TABLE crm_jobs ADD COLUMN diagnostic TEXT NOT NULL DEFAULT ''
    CHECK (diagnostic IN ('', 'credential_unavailable', 'invalid_config', 'invalid_credentials',
        'permission_denied', 'rate_limited', 'provider_unavailable', 'request_timeout', 'invalid_response',
        'unsupported_currency', 'account_mismatch', 'resource_limit_exceeded', 'resource_not_found',
        'request_rejected', 'pagination_inconsistency', 'lease_expired', 'cancelled', 'storage_unavailable'));

ALTER TABLE crm_snapshots
    ADD COLUMN product_count INTEGER NOT NULL DEFAULT 0 CHECK (product_count BETWEEN 0 AND 50000),
    ADD COLUMN offer_count INTEGER NOT NULL DEFAULT 0 CHECK (offer_count BETWEEN 0 AND 50000);

UPDATE crm_snapshots s SET
    product_count = (SELECT count(*) FROM crm_observations o
        WHERE (o.brand_id,o.connection_id,o.snapshot_id)=(s.brand_id,s.connection_id,s.id) AND o.kind='product'),
    offer_count = (SELECT count(*) FROM crm_observations o
        WHERE (o.brand_id,o.connection_id,o.snapshot_id)=(s.brand_id,s.connection_id,s.id)
            AND o.kind IN ('variant','standalone'));

CREATE TABLE crm_provider_quota (
    provider TEXT NOT NULL CHECK (provider IN ('moysklad')),
    quota_key TEXT NOT NULL CHECK (quota_key='unverified' OR quota_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
    next_at TIMESTAMPTZ NOT NULL,
    holder TEXT,
    hold_until TIMESTAMPTZ,
    PRIMARY KEY (provider,quota_key),
    CHECK ((holder IS NULL) = (hold_until IS NULL))
);

CREATE INDEX crm_jobs_manual_pacing ON crm_jobs (brand_id,created_at DESC);

CREATE TABLE crm_discovery_limits (
    brand_id BIGINT PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
    available_at TIMESTAMPTZ NOT NULL
);
