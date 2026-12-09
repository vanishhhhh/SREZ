-- Provisional number until payment and Workspace migrations are coordinated.
CREATE TABLE order_delivery_snapshots (
    order_id BIGINT PRIMARY KEY REFERENCES orders(id),
    format_version SMALLINT NOT NULL DEFAULT 1 CHECK (format_version = 1),
    region TEXT NOT NULL CHECK (char_length(region) <= 120),
    city TEXT NOT NULL CHECK (char_length(btrim(city)) BETWEEN 1 AND 120),
    street TEXT NOT NULL CHECK (char_length(street) <= 120),
    no_street BOOLEAN NOT NULL CHECK ((btrim(street) = '') = no_street),
    house TEXT NOT NULL CHECK (char_length(btrim(house)) BETWEEN 1 AND 32),
    building TEXT NOT NULL CHECK (char_length(building) <= 32),
    structure TEXT NOT NULL CHECK (char_length(structure) <= 32),
    apartment TEXT NOT NULL CHECK (char_length(apartment) <= 32),
    postal_code TEXT NOT NULL CHECK (postal_code ~ '^[0-9]{6}$'),
    recipient_name TEXT NOT NULL CHECK (char_length(btrim(recipient_name)) BETWEEN 2 AND 120),
    phone TEXT NOT NULL CHECK (phone ~ '^\+7[0-9]{10}$'),
    comment TEXT NOT NULL CHECK (char_length(comment) <= 500)
);

CREATE TABLE address_suggestion_budgets (
    budget_key TEXT NOT NULL,
    window_start TIMESTAMPTZ NOT NULL,
    used INTEGER NOT NULL CHECK (used > 0),
    PRIMARY KEY (budget_key, window_start)
);
CREATE INDEX address_suggestion_budget_expiry ON address_suggestion_budgets (window_start);
