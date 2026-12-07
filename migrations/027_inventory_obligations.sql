ALTER TABLE order_items ADD UNIQUE (id, brand_id, product_variant_id, product_id, quantity);
ALTER TABLE inventory_balances ADD UNIQUE (brand_id, variant_id, product_id);

CREATE TABLE inventory_obligations (
    order_item_id BIGINT PRIMARY KEY,
    brand_id BIGINT NOT NULL,
    variant_id BIGINT NOT NULL,
    product_id BIGINT NOT NULL,
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    state TEXT NOT NULL CHECK (state IN ('held', 'allocated', 'released', 'consumed')),
    FOREIGN KEY (order_item_id, brand_id, variant_id, product_id, quantity)
        REFERENCES order_items (id, brand_id, product_variant_id, product_id, quantity),
    FOREIGN KEY (brand_id, variant_id, product_id)
        REFERENCES inventory_balances (brand_id, variant_id, product_id),
    UNIQUE (order_item_id, brand_id, variant_id)
);
CREATE INDEX inventory_obligations_balance ON inventory_obligations (brand_id, variant_id);

CREATE FUNCTION protect_inventory_obligation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' AND NEW.state = 'held' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF (NEW.order_item_id, NEW.brand_id, NEW.variant_id, NEW.product_id, NEW.quantity)
            = (OLD.order_item_id, OLD.brand_id, OLD.variant_id, OLD.product_id, OLD.quantity)
            AND ((OLD.state = 'held' AND NEW.state IN ('allocated', 'released'))
              OR (OLD.state = 'allocated' AND NEW.state IN ('released', 'consumed'))) THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'invalid inventory obligation transition' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER inventory_obligation_transition BEFORE INSERT OR UPDATE OR DELETE
    ON inventory_obligations FOR EACH ROW EXECUTE FUNCTION protect_inventory_obligation();
CREATE TRIGGER inventory_obligation_no_truncate BEFORE TRUNCATE
    ON inventory_obligations FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();

ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_kind_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_kind_check CHECK (kind IN (
    'initial_count', 'replenishment', 'correction', 'reservation', 'release', 'allocation',
    'allocation_release', 'shipment_handover', 'return_receipt'
));
ALTER TABLE inventory_movements ADD COLUMN command JSONB,
    ADD COLUMN order_item_id BIGINT,
    ADD COLUMN legacy_available BIGINT CHECK (legacy_available >= 0),
    ADD CHECK (command IS NULL OR ((legacy_available IS NOT NULL) = (kind = 'initial_count'))),
    ADD FOREIGN KEY (order_item_id, brand_id, variant_id)
        REFERENCES inventory_obligations (order_item_id, brand_id, variant_id),
    ADD CHECK (command IS NULL OR
        ((order_item_id IS NOT NULL) = (kind IN ('reservation', 'release', 'allocation', 'allocation_release', 'shipment_handover'))));
-- Phase 4A journal entries are preserved. UUIDs for new commands are globally unique.
CREATE UNIQUE INDEX inventory_movements_command_key ON inventory_movements (source_key) WHERE command IS NOT NULL;
