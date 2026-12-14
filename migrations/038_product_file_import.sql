ALTER TABLE product_import_sessions
    ADD COLUMN file_import BOOLEAN NOT NULL DEFAULT false,
    ADD FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE RESTRICT,
    ALTER COLUMN connection_id DROP NOT NULL,
    ALTER COLUMN snapshot_id DROP NOT NULL,
    ALTER COLUMN config_generation DROP NOT NULL,
    ALTER COLUMN credential_generation DROP NOT NULL,
    ADD CONSTRAINT product_import_session_source CHECK (
        (file_import AND connection_id IS NULL AND snapshot_id IS NULL
            AND config_generation IS NULL AND credential_generation IS NULL)
        OR
        (NOT file_import AND connection_id IS NOT NULL AND snapshot_id IS NOT NULL
            AND config_generation IS NOT NULL AND credential_generation IS NOT NULL)
    );

ALTER TABLE product_import_results
    DROP CONSTRAINT product_import_results_state_check,
    ADD CHECK (state IN ('queued','created','imported','rejected','excluded'));

CREATE INDEX product_import_file_retention ON product_import_sessions (expires_at, brand_id, id)
    WHERE file_import AND state NOT IN ('queued','running');

CREATE TABLE product_import_file_keys (
    brand_id BIGINT NOT NULL,
    source_key TEXT NOT NULL CHECK (source_key ~ '^[0-9a-f]{64}$'),
    product_id BIGINT NOT NULL,
    PRIMARY KEY (brand_id, source_key),
    FOREIGN KEY (product_id,brand_id) REFERENCES products(id,brand_id) ON DELETE CASCADE
);
CREATE INDEX product_import_file_keys_product ON product_import_file_keys (product_id,brand_id);

CREATE TABLE product_import_upload_limits (
    brand_id BIGINT PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
    window_started_at TIMESTAMPTZ NOT NULL,
    uploads INTEGER NOT NULL CHECK (uploads BETWEEN 1 AND 20)
);
