CREATE TABLE payment_recovery_audit (
    payment_id TEXT PRIMARY KEY REFERENCES payment_attempts(id),
    provider_id TEXT NOT NULL UNIQUE,
    operator_login TEXT NOT NULL,
    merchant_id TEXT NOT NULL,
    order_id BIGINT NOT NULL,
    amount_kopecks BIGINT NOT NULL,
    provider_status TEXT NOT NULL,
    verified_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
