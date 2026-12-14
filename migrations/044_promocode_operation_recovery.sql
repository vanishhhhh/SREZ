-- One outstanding operation per buyer, or per campaign creator and brand.
-- Existing idempotency tables remain the authoritative committed results.
CREATE TABLE promocode_operation_slots (
 actor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 brand_scope BIGINT NOT NULL CHECK (brand_scope >= 0),
 request_key TEXT COLLATE "C" NOT NULL UNIQUE,
 PRIMARY KEY (actor_id, brand_scope)
);

ALTER TABLE brand_orders ADD COLUMN snapshot_brand_name TEXT;
