CREATE TABLE brand_fulfillments (
    brand_order_id BIGINT PRIMARY KEY REFERENCES brand_orders(id),
    state TEXT NOT NULL CHECK (state IN ('ready','picking','ready_for_shipment','handed_over','delivered','exception','cancelled')),
    version BIGINT NOT NULL CHECK (version > 0),
    synthetic BOOLEAN NOT NULL,
    returned BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE brand_fulfillment_events (
    source_key UUID PRIMARY KEY,
    brand_order_id BIGINT NOT NULL REFERENCES brand_fulfillments(brand_order_id),
    actor_user_id BIGINT NOT NULL CHECK (actor_user_id > 0),
    action TEXT NOT NULL CHECK (action IN ('approve','pick','pack','handover','deliver','report_exception','cancel','receive_return')),
    expected_version BIGINT NOT NULL CHECK (expected_version >= 0),
    state TEXT NOT NULL,
    evidence TEXT NOT NULL CHECK (length(evidence) <= 80),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (brand_order_id, expected_version)
);
CREATE INDEX brand_fulfillment_events_order ON brand_fulfillment_events (brand_order_id, created_at);
CREATE TRIGGER brand_fulfillment_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON brand_fulfillment_events FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();

ALTER TABLE order_items ADD UNIQUE (order_id, product_variant_id, brand_id);
CREATE TABLE legacy_fulfillment_resolutions (
    order_id BIGINT NOT NULL,
    variant_id BIGINT NOT NULL,
    brand_id BIGINT NOT NULL,
    source_key UUID NOT NULL UNIQUE,
    actor_user_id BIGINT NOT NULL CHECK (actor_user_id > 0),
    reason TEXT NOT NULL CHECK (reason IN ('verified_handover','verified_other_resolution')),
    evidence TEXT NOT NULL CHECK (evidence ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
    resolved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (order_id, variant_id),
    FOREIGN KEY (order_id, variant_id) REFERENCES order_reservations (order_id, product_variant_id),
    FOREIGN KEY (order_id, variant_id, brand_id) REFERENCES order_items (order_id, product_variant_id, brand_id)
);
CREATE INDEX legacy_fulfillment_resolutions_variant ON legacy_fulfillment_resolutions(variant_id, order_id);
CREATE TRIGGER legacy_fulfillment_resolutions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON legacy_fulfillment_resolutions FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();

CREATE FUNCTION require_consumed_legacy_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM order_reservations r
        JOIN order_items i ON i.order_id=r.order_id AND i.product_variant_id=r.product_variant_id
        WHERE r.order_id=NEW.order_id AND r.product_variant_id=NEW.variant_id AND i.brand_id=NEW.brand_id
          AND r.quantity=i.quantity AND r.consumed_at IS NOT NULL AND r.released_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM inventory_obligations o WHERE o.order_item_id=i.id)
    ) THEN
        RAISE EXCEPTION 'legacy resolution requires a matching consumed reservation' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER legacy_fulfillment_requires_consumption BEFORE INSERT
    ON legacy_fulfillment_resolutions FOR EACH ROW EXECUTE FUNCTION require_consumed_legacy_reservation();
