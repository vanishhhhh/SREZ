CREATE TABLE payment_refund_operators (
    user_id BIGINT PRIMARY KEY REFERENCES users(id)
);

CREATE TABLE payment_refund_operator_audit (
    refund_id TEXT PRIMARY KEY REFERENCES payment_refunds(id),
    operator_id BIGINT NOT NULL REFERENCES users(id),
    requested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER payment_refund_operator_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON payment_refund_operator_audit FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();
