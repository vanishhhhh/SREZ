-- Provisional number until the payment migration sequence is finalized.
CREATE TABLE brand_orders (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id),
    -- Historical identity, like order_items.brand_id. A missing catalog brand
    -- must not prevent migration or transfer history to a different tenant.
    brand_id BIGINT NOT NULL CHECK (brand_id > 0),
    created_at TIMESTAMPTZ NOT NULL,
    UNIQUE (order_id, brand_id)
);
CREATE INDEX brand_orders_list ON brand_orders (brand_id, created_at DESC, id DESC);
CREATE INDEX order_items_brand_order ON order_items (order_id, brand_id, id);
CREATE INDEX payment_refunds_payment ON payment_refunds (payment_id);

INSERT INTO brand_orders (order_id, brand_id, created_at)
SELECT DISTINCT o.id, i.brand_id, o.created_at
FROM orders o JOIN order_items i ON i.order_id = o.id
ORDER BY o.id, i.brand_id;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM orders o
        LEFT JOIN order_items i ON i.order_id = o.id
        GROUP BY o.id, o.total_kopecks
        HAVING COALESCE(SUM(i.subtotal_kopecks), 0) <> o.total_kopecks
    ) THEN
        RAISE EXCEPTION 'Cannot backfill Brand Orders: customer order totals diverge from snapshots';
    END IF;
END $$;

ALTER TABLE order_items
    ADD CONSTRAINT order_items_brand_order_fk FOREIGN KEY (order_id, brand_id)
        REFERENCES brand_orders (order_id, brand_id),
    -- Historical media remains optional and does not participate in media ACLs.
    ADD COLUMN snapshot_media_id BIGINT CHECK (snapshot_media_id > 0);
