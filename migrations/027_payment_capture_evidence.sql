ALTER TABLE payment_attempts ADD COLUMN provider_captured_at TIMESTAMPTZ;
ALTER TABLE payment_attempts ADD COLUMN claim_generation BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN lease_until TIMESTAMPTZ;
ALTER TABLE payment_refunds ADD COLUMN claim_generation BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN lease_until TIMESTAMPTZ;
