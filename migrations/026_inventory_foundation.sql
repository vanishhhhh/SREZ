-- Provisional. Existing catalog stock stays authoritative throughout Phase 4A.
-- Brand ID is the warehouse ID. Each composite FK preserves a link in the
-- catalog ownership chain, including when a parent row is reassigned.
ALTER TABLE products ADD UNIQUE (id, brand_id);
ALTER TABLE product_colors ADD UNIQUE (id, product_id);
ALTER TABLE product_variants ADD UNIQUE (id, product_color_id);

CREATE TABLE inventory_balances (
    brand_id BIGINT NOT NULL,
    product_id BIGINT NOT NULL,
    color_id BIGINT NOT NULL,
    variant_id BIGINT NOT NULL,
    on_hand BIGINT NOT NULL CHECK (on_hand >= 0),
    held BIGINT NOT NULL CHECK (held >= 0 AND held <= on_hand),
    allocated BIGINT NOT NULL CHECK (allocated >= 0 AND allocated <= on_hand - held),
    available BIGINT GENERATED ALWAYS AS (on_hand - held - allocated) STORED,
    version BIGINT NOT NULL CHECK (version > 0),
    activated_at TIMESTAMPTZ,
    PRIMARY KEY (brand_id, variant_id),
    CONSTRAINT inventory_phase_4a_no_activation CHECK (activated_at IS NULL),
    CONSTRAINT inventory_balance_product_fk FOREIGN KEY (product_id, brand_id) REFERENCES products (id, brand_id),
    CONSTRAINT inventory_balance_color_fk FOREIGN KEY (color_id, product_id) REFERENCES product_colors (id, product_id),
    CONSTRAINT inventory_balance_variant_fk FOREIGN KEY (variant_id, color_id) REFERENCES product_variants (id, product_color_id)
);
CREATE INDEX inventory_balance_variants ON inventory_balances (variant_id, color_id);
CREATE INDEX inventory_balance_colors ON inventory_balances (color_id, product_id);
CREATE INDEX inventory_balance_products ON inventory_balances (product_id, brand_id);

CREATE TABLE inventory_movements (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand_id BIGINT NOT NULL,
    variant_id BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN (
        'initial_count', 'replenishment', 'correction', 'reservation', 'release', 'allocation',
        'shipment_handover', 'return_receipt'
    )),
    on_hand_delta BIGINT NOT NULL,
    held_delta BIGINT NOT NULL,
    allocated_delta BIGINT NOT NULL,
    actor_user_id BIGINT CHECK (actor_user_id > 0),
    -- System events have no operator. Keep only a reason code in this ledger.
    reason_code TEXT NOT NULL CHECK (reason_code ~ '^[a-z][a-z0-9_]{0,47}$'),
    source_key UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (brand_id, variant_id) REFERENCES inventory_balances (brand_id, variant_id),
    UNIQUE (brand_id, variant_id, kind, source_key)
);
CREATE INDEX inventory_movements_page ON inventory_movements (brand_id, variant_id, id DESC);

CREATE FUNCTION reject_inventory_history_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'inventory movements are immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER inventory_movement_no_rewrite
    BEFORE UPDATE OR DELETE OR TRUNCATE ON inventory_movements
    FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();

-- An unreleased consumed reservation remains a possible obligation until
-- explicitly reconciled. Preserve its catalog identity as well as open holds.
CREATE INDEX order_reservations_unreleased_variant
    ON order_reservations (product_variant_id) WHERE released_at IS NULL;
CREATE FUNCTION protect_variant_inventory_obligations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM order_reservations WHERE product_variant_id = OLD.id AND released_at IS NULL) THEN
        RAISE EXCEPTION 'variant has unresolved inventory obligations'
            USING ERRCODE = '23503', CONSTRAINT = 'inventory_variant_obligations';
    END IF;
    RETURN OLD;
END;
$$;
CREATE TRIGGER inventory_protect_variant
    BEFORE DELETE ON product_variants FOR EACH ROW EXECUTE FUNCTION protect_variant_inventory_obligations();
