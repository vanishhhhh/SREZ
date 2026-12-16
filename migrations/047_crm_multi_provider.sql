-- Additive rollout. Existing MoySklad UUIDs, mappings and encrypted credentials stay intact.
CREATE TABLE crm_provider_accounts (
    brand_id BIGINT NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
    provider TEXT NOT NULL CHECK (provider='bitrix24'),
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    verified_domain TEXT NOT NULL CHECK (
        length(verified_domain) BETWEEN 4 AND 253 AND
        verified_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
    ),
    member_id TEXT CHECK (octet_length(member_id) BETWEEN 1 AND 255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    verified_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (brand_id,provider,id),
    UNIQUE (brand_id,provider,verified_domain),
    UNIQUE (brand_id,provider,member_id)
);

-- A conditional FK using a nullable column avoids rewriting existing accounts.
ALTER TABLE crm_connections
    DROP CONSTRAINT crm_connections_provider_check,
    ADD CHECK (provider IN ('moysklad','bitrix24')),
    ADD COLUMN portal_account_id UUID,
    ADD CHECK ((provider='moysklad' AND portal_account_id IS NULL) OR
        (provider='bitrix24' AND portal_account_id IS NOT NULL AND portal_account_id=external_account_id)),
    ADD FOREIGN KEY (brand_id,provider,portal_account_id)
        REFERENCES crm_provider_accounts(brand_id,provider,id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX crm_one_live_portal_per_brand ON crm_connections(brand_id)
    WHERE provider='bitrix24' AND state<>'revoked';

ALTER TABLE crm_provider_quota DROP CONSTRAINT crm_provider_quota_provider_check,
    ADD CHECK (provider IN ('moysklad','bitrix24'));

-- Leave the old brand-only limit table compatible with running MoySklad binaries.
CREATE TABLE crm_portal_verification_limits (
    brand_id BIGINT PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
    available_at TIMESTAMPTZ NOT NULL
);
