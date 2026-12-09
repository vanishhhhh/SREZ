CREATE TABLE sandbox_payment_recovery_requests (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id TEXT NOT NULL REFERENCES payment_attempts(id),
    candidate TEXT NOT NULL CHECK (candidate ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
    operator_login TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    result TEXT CHECK (result IN ('verified','rejected')),
    completed_at TIMESTAMPTZ,
    claim BIGINT NOT NULL DEFAULT 0,
    lease_until TIMESTAMPTZ,
    CHECK ((result IS NULL) = (completed_at IS NULL))
);
CREATE UNIQUE INDEX sandbox_payment_recovery_single_pending
    ON sandbox_payment_recovery_requests(payment_id) WHERE result IS NULL;
CREATE INDEX sandbox_payment_recovery_due
    ON sandbox_payment_recovery_requests(id) WHERE result IS NULL;

CREATE FUNCTION request_sandbox_payment_recovery(attempt TEXT, provider_candidate TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_roles actor, pg_roles recovery
        WHERE actor.rolname=session_user AND NOT actor.rolsuper
          AND recovery.rolname='srez_payment_recovery' AND NOT recovery.rolcanlogin
          AND pg_has_role(actor.oid,recovery.oid,'MEMBER')
    ) OR NOT (
        current_database()='srez_payments_sandbox'
        OR EXISTS (SELECT 1 FROM deployment_mode WHERE singleton AND demo)
    ) THEN
        RAISE EXCEPTION 'recovery unavailable' USING ERRCODE='42501';
    END IF;
    INSERT INTO sandbox_payment_recovery_requests(payment_id,candidate,operator_login)
    SELECT p.id,provider_candidate,session_user
    FROM payment_attempts p
    WHERE p.id=attempt AND p.test AND p.status='manual_review' AND p.provider_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM sandbox_payment_recovery_requests r
        WHERE r.payment_id=p.id AND r.created_at>clock_timestamp()-interval '1 minute'
      )
    ON CONFLICT(payment_id) WHERE result IS NULL DO NOTHING;
END;
$$;

DO $$
BEGIN
    EXECUTE format(
        'ALTER FUNCTION request_sandbox_payment_recovery(TEXT,TEXT) SET search_path TO pg_catalog,%I,pg_temp',
        current_schema()
    );
END;
$$;
REVOKE ALL ON FUNCTION request_sandbox_payment_recovery(TEXT,TEXT) FROM PUBLIC;

CREATE TRIGGER payment_recovery_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
    ON payment_recovery_audit FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();
