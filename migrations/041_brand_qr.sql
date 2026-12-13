CREATE TABLE brand_qr (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand_id bigint NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    public_code text NOT NULL UNIQUE CHECK (public_code ~ '^[0-9a-f]{32}$'),
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
    active boolean NOT NULL DEFAULT true,
    visits bigint NOT NULL DEFAULT 0 CHECK (visits >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (brand_id, id)
);

CREATE TABLE brand_qr_visits (
    digest bytea PRIMARY KEY,
    brand_id bigint NOT NULL,
    qr_id bigint NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
    FOREIGN KEY (brand_id, qr_id) REFERENCES brand_qr(brand_id,id) ON DELETE CASCADE
);
CREATE INDEX brand_qr_visits_expiry ON brand_qr_visits(expires_at);
CREATE INDEX brand_qr_visits_code ON brand_qr_visits(brand_id,qr_id);

-- Keep a first-follow marker through unfollows, even for organic traffic.
CREATE TABLE brand_first_follows (
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    brand_id bigint NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    qr_id bigint,
    PRIMARY KEY (user_id,brand_id),
    FOREIGN KEY (brand_id,qr_id) REFERENCES brand_qr(brand_id,id) ON DELETE CASCADE
);
CREATE INDEX brand_first_follows_qr ON brand_first_follows(brand_id,qr_id);
INSERT INTO brand_first_follows(user_id,brand_id)
SELECT user_id,brand_id FROM brand_follows;
