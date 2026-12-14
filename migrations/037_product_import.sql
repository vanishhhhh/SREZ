ALTER TABLE crm_connections ADD UNIQUE (brand_id, id, provider, external_account_id);

ALTER TABLE crm_external_ids
    ADD COLUMN provider TEXT,
    ADD COLUMN external_account_id UUID;
UPDATE crm_external_ids m SET provider=c.provider, external_account_id=c.external_account_id
    FROM crm_connections c WHERE (c.brand_id,c.id)=(m.brand_id,m.connection_id);
ALTER TABLE crm_external_ids
    ALTER COLUMN provider SET NOT NULL,
    ALTER COLUMN external_account_id SET NOT NULL,
    ADD FOREIGN KEY (brand_id,connection_id,provider,external_account_id)
        REFERENCES crm_connections (brand_id,id,provider,external_account_id) ON DELETE RESTRICT,
    ADD UNIQUE (brand_id,provider,external_account_id,kind,external_id);

-- Keep the existing mapping insert contract while deriving account identity
-- from the same tenant-scoped connection used by the foreign key.
CREATE FUNCTION crm_fill_mapping_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    SELECT c.provider, c.external_account_id INTO NEW.provider, NEW.external_account_id
    FROM crm_connections c WHERE (c.brand_id,c.id)=(NEW.brand_id,NEW.connection_id);
    IF NOT FOUND THEN
        RAISE foreign_key_violation USING MESSAGE = 'CRM mapping connection does not exist in this brand';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER crm_fill_mapping_account BEFORE INSERT ON crm_external_ids
    FOR EACH ROW WHEN (NEW.provider IS NULL AND NEW.external_account_id IS NULL)
    EXECUTE FUNCTION crm_fill_mapping_account();

CREATE INDEX crm_observations_import_parent ON crm_observations
    (brand_id,connection_id,snapshot_id,parent_external_id,(COALESCE(archived,false)),external_id)
    WHERE kind='variant';

CREATE TABLE product_import_sessions (
    brand_id BIGINT NOT NULL,
    connection_id BIGINT NOT NULL,
    snapshot_id BIGINT NOT NULL,
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    actor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    config_generation BIGINT NOT NULL,
    credential_generation BIGINT NOT NULL,
    preview JSONB NOT NULL CHECK (jsonb_typeof(preview)='object' AND pg_column_size(preview)<=1048576),
    selection JSONB NOT NULL DEFAULT '[]' CHECK (
        jsonb_typeof(selection)='array' AND jsonb_array_length(selection)<=20),
    revision TEXT NOT NULL CHECK (octet_length(revision)=64),
    state TEXT NOT NULL DEFAULT 'preview' CHECK (state IN ('preview','queued','running','completed','cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    deadline_at TIMESTAMPTZ,
    PRIMARY KEY (brand_id,id),
    FOREIGN KEY (brand_id,connection_id,snapshot_id) REFERENCES crm_snapshots(brand_id,connection_id,id)
        ON DELETE RESTRICT,
    CHECK ((state='preview')=(deadline_at IS NULL))
);
CREATE INDEX product_import_sessions_retention ON product_import_sessions (brand_id, expires_at);
CREATE UNIQUE INDEX product_import_sessions_one_active ON product_import_sessions (brand_id)
    WHERE state IN ('queued','running');
CREATE INDEX product_import_sessions_work ON product_import_sessions (updated_at,id)
    WHERE state IN ('queued','running');

CREATE TABLE product_import_results (
    brand_id BIGINT NOT NULL,
    session_id BIGINT NOT NULL,
    item INTEGER NOT NULL CHECK (item BETWEEN 0 AND 19),
    name TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','created','imported','rejected')),
    code TEXT NOT NULL DEFAULT '',
    product_id BIGINT,
    attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    PRIMARY KEY (brand_id,session_id,item),
    FOREIGN KEY (brand_id,session_id) REFERENCES product_import_sessions(brand_id,id) ON DELETE CASCADE
);
