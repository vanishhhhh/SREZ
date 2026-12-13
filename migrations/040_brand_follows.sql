CREATE TABLE brand_follows (
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    brand_id bigint NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, brand_id)
);
CREATE INDEX brand_follows_by_brand ON brand_follows(brand_id);
CREATE INDEX brand_follows_recent ON brand_follows(user_id, created_at DESC, brand_id DESC);
