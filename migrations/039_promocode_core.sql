CREATE TABLE promocodes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand_id BIGINT NOT NULL REFERENCES brands(id),
    created_by BIGINT NOT NULL REFERENCES users(id),
    code TEXT COLLATE "C" NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'),
    name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
    discount_kind TEXT NOT NULL,
    discount_value BIGINT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('all_products', 'selected_products')),
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    total_limit BIGINT CHECK (total_limit > 0),
    buyer_limit BIGINT CHECK (buyer_limit > 0),
    min_eligible_kopecks BIGINT NOT NULL CHECK (min_eligible_kopecks >= 0),
    first_purchase_only BOOLEAN NOT NULL DEFAULT FALSE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
    terms_locked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT promocodes_code_unique UNIQUE (code),
    UNIQUE (id, brand_id),
    UNIQUE (id, brand_id, scope),
    CHECK ((discount_kind = 'percent' AND discount_value BETWEEN 1 AND 10000)
        OR (discount_kind = 'fixed' AND discount_value > 0)),
    CHECK (isfinite(starts_at) AND isfinite(ends_at) AND starts_at < ends_at),
    CHECK (buyer_limit <= total_limit),
    CHECK (updated_at >= created_at AND (terms_locked_at IS NULL OR terms_locked_at >= created_at))
);
CREATE INDEX promocodes_brand_page ON promocodes (brand_id, id DESC);

CREATE TABLE promocode_products (
    promocode_id BIGINT NOT NULL,
    brand_id BIGINT NOT NULL,
    product_id BIGINT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'selected_products' CHECK (scope = 'selected_products'),
    PRIMARY KEY (promocode_id, product_id),
    FOREIGN KEY (promocode_id, brand_id, scope) REFERENCES promocodes(id, brand_id, scope),
    FOREIGN KEY (product_id, brand_id) REFERENCES products(id, brand_id) ON DELETE CASCADE
);
CREATE INDEX promocode_products_catalog ON promocode_products (product_id, brand_id);

CREATE TABLE promocode_audit (
    promocode_id BIGINT NOT NULL,
    brand_id BIGINT NOT NULL,
    revision BIGINT NOT NULL CHECK (revision > 0),
    actor_id BIGINT NOT NULL REFERENCES users(id),
    action TEXT NOT NULL CHECK (action IN ('create', 'edit', 'enable', 'disable')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    before_state JSONB,
    after_state JSONB NOT NULL CHECK (jsonb_typeof(after_state) = 'object'),
    PRIMARY KEY (promocode_id, revision),
    FOREIGN KEY (promocode_id, brand_id) REFERENCES promocodes(id, brand_id),
    CHECK ((action = 'create' AND before_state IS NULL)
        OR (action <> 'create' AND before_state IS NOT NULL AND jsonb_typeof(before_state) = 'object'))
);

CREATE TABLE promocode_create_requests (
    brand_id BIGINT NOT NULL,
    actor_id BIGINT NOT NULL REFERENCES users(id),
    request_key TEXT COLLATE "C" NOT NULL CHECK (request_key ~ '^[A-Za-z0-9._:-]{16,128}$'),
    request_hash BYTEA NOT NULL CHECK (octet_length(request_hash) = 32),
    promocode_id BIGINT NOT NULL,
    PRIMARY KEY (brand_id, actor_id, request_key),
    FOREIGN KEY (promocode_id, brand_id) REFERENCES promocodes(id, brand_id)
);

CREATE TABLE promocode_create_budgets (
    scope TEXT NOT NULL CHECK (scope IN ('brand', 'actor')),
    subject_id BIGINT NOT NULL CHECK (subject_id > 0),
    brand_id BIGINT GENERATED ALWAYS AS (CASE WHEN scope = 'brand' THEN subject_id END) STORED REFERENCES brands(id) ON DELETE CASCADE,
    actor_id BIGINT GENERATED ALWAYS AS (CASE WHEN scope = 'actor' THEN subject_id END) STORED REFERENCES users(id) ON DELETE CASCADE,
    window_ends_at TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL CHECK (attempts BETWEEN 1 AND CASE WHEN scope = 'brand' THEN 10 ELSE 25 END),
    PRIMARY KEY (scope, subject_id)
);

-- Phase 2 sets terms_locked_at in the transaction which creates the first
-- redemption hold, under the same brand lock used by campaign edits.
CREATE FUNCTION guard_promocode_update() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.code IS DISTINCT FROM OLD.code OR NEW.brand_id IS DISTINCT FROM OLD.brand_id
        OR NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at
        OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
        RAISE EXCEPTION 'immutable promocode identity' USING ERRCODE = '23514';
    END IF;
    IF NEW.revision <> OLD.revision + 1 OR NEW.updated_at < OLD.updated_at THEN
        RAISE EXCEPTION 'invalid promocode revision' USING ERRCODE = '23514';
    END IF;
    IF OLD.terms_locked_at IS NOT NULL AND (
        NEW.terms_locked_at IS DISTINCT FROM OLD.terms_locked_at OR
        ROW(NEW.discount_kind, NEW.discount_value, NEW.scope, NEW.starts_at, NEW.ends_at,
            NEW.total_limit, NEW.buyer_limit, NEW.min_eligible_kopecks, NEW.first_purchase_only)
        IS DISTINCT FROM
        ROW(OLD.discount_kind, OLD.discount_value, OLD.scope, OLD.starts_at, OLD.ends_at,
            OLD.total_limit, OLD.buyer_limit, OLD.min_eligible_kopecks, OLD.first_purchase_only)
    ) THEN
        RAISE EXCEPTION 'immutable reserved promocode terms' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER promocode_update_guard BEFORE UPDATE ON promocodes
FOR EACH ROW EXECUTE FUNCTION guard_promocode_update();

-- A catalog deletion may remove a live selection even when the owner cannot
-- edit its historical terms. The original selection remains in the audit.
CREATE FUNCTION guard_promocode_products() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    campaign_id BIGINT;
    campaign_brand BIGINT;
    locked_at TIMESTAMPTZ;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'immutable promocode product identity' USING ERRCODE = '23514';
    ELSIF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT 1 FROM products WHERE id = OLD.product_id AND brand_id = OLD.brand_id) THEN
            RETURN OLD;
        END IF;
        campaign_id := OLD.promocode_id;
        campaign_brand := OLD.brand_id;
    ELSE
        campaign_id := NEW.promocode_id;
        campaign_brand := NEW.brand_id;
    END IF;
    SELECT terms_locked_at INTO locked_at FROM promocodes
    WHERE id = campaign_id AND brand_id = campaign_brand FOR UPDATE;
    IF locked_at IS NOT NULL THEN
        RAISE EXCEPTION 'immutable reserved promocode product scope' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER promocode_products_guard BEFORE INSERT OR UPDATE OR DELETE ON promocode_products
FOR EACH ROW EXECUTE FUNCTION guard_promocode_products();

CREATE FUNCTION prevent_promocode_audit_change() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'immutable promocode audit' USING ERRCODE = '23514';
END $$;

CREATE TRIGGER promocode_audit_append_only BEFORE UPDATE OR DELETE ON promocode_audit
FOR EACH ROW EXECUTE FUNCTION prevent_promocode_audit_change();
