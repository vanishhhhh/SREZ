CREATE TABLE crm_bitrix24_settings (
 brand_id BIGINT NOT NULL,
 connection_id BIGINT NOT NULL,
 provider TEXT NOT NULL DEFAULT 'bitrix24' CHECK (provider='bitrix24'),
 account_id UUID NOT NULL,
 category_id BIGINT NOT NULL CHECK (category_id>=0),
 stage_id TEXT NOT NULL CHECK (length(stage_id) BETWEEN 1 AND 128),
 key_field TEXT NOT NULL CHECK (key_field ~ '^UF_CRM_[A-Z0-9_]{1,100}$'),
 responsible_id BIGINT NOT NULL DEFAULT 0 CHECK (responsible_id>=0),
 PRIMARY KEY (brand_id,connection_id),
 FOREIGN KEY (brand_id,connection_id,provider,account_id)
 REFERENCES crm_connections(brand_id,id,provider,external_account_id)
);
ALTER TABLE crm_audit_events DROP CONSTRAINT crm_audit_events_event_check,
 ADD CHECK (event IN ('created','checked','settings_changed','credentials_replaced','disabled','revoked','resumed',
 'job_pending','job_running','job_retrying','job_succeeded','job_failed','job_cancelled'));

CREATE TABLE crm_portal_discovery_limits (
    brand_id BIGINT PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
    available_at TIMESTAMPTZ NOT NULL
);
