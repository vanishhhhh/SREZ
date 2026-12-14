CREATE TABLE brand_shipments (
    brand_order_id BIGINT PRIMARY KEY REFERENCES brand_orders(id),
    carrier TEXT NOT NULL CHECK (carrier IN ('postal','courier','pickup','other')),
    tracking TEXT NOT NULL CHECK (tracking ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,63}$'),
    version BIGINT NOT NULL CHECK (version > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE fulfillment_operator_evidence (
    id UUID PRIMARY KEY,
    brand_order_id BIGINT NOT NULL REFERENCES brand_orders(id),
    actor_user_id BIGINT NOT NULL CHECK (actor_user_id > 0),
    action TEXT NOT NULL,
    provenance TEXT NOT NULL CHECK (provenance IN ('operator_attestation','verified_disposition')),
    variant_id BIGINT,
    record_digest TEXT CHECK (record_digest ~ '^[0-9a-f]{64}$'),
    recorded_by TEXT NOT NULL DEFAULT session_user,
    CHECK ((record_digest IS NOT NULL) = (provenance='verified_disposition')),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK ((variant_id IS NOT NULL) = (provenance='verified_disposition')),
    CHECK (variant_id IS NULL OR variant_id>0)
);
CREATE TABLE shipment_metadata_events (
    evidence_id UUID PRIMARY KEY REFERENCES fulfillment_operator_evidence(id),
    carrier TEXT NOT NULL,
    tracking TEXT NOT NULL,
    expected_version BIGINT NOT NULL CHECK (expected_version >= 0)
);
CREATE TABLE fulfillment_recipient_audit (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand_order_id BIGINT NOT NULL REFERENCES brand_orders(id),
    actor_user_id BIGINT NOT NULL CHECK (actor_user_id > 0),
    fulfillment_version BIGINT NOT NULL,
    event TEXT NOT NULL CHECK(event IN ('authorized','viewed')),
    source_key UUID UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK ((event='authorized') = (source_key IS NOT NULL))
);
CREATE INDEX fulfillment_recipient_access ON fulfillment_recipient_audit
    (brand_order_id,actor_user_id,fulfillment_version,created_at) WHERE event='authorized';
CREATE TRIGGER operator_evidence_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON fulfillment_operator_evidence FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();
CREATE TRIGGER shipment_metadata_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON shipment_metadata_events FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();
CREATE TRIGGER recipient_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON fulfillment_recipient_audit FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();
