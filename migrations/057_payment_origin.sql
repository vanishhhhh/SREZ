-- Historical attempts lack provenance. Do not infer it from provider IDs.
ALTER TABLE payment_attempts ADD COLUMN origin text NOT NULL DEFAULT 'unknown'
    CHECK (origin IN ('unknown','simulation','yookassa_test'));
-- Only new attempts can carry external evidence. Legacy rows may be
-- downgraded to simulation by the isolated fixture upgrade, never promoted.
CREATE FUNCTION protect_payment_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.origin IS DISTINCT FROM NEW.origin
       AND NOT (OLD.origin='unknown' AND NEW.origin='simulation') THEN
        RAISE EXCEPTION 'immutable payment origin' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER payment_origin_fixed BEFORE UPDATE OF origin ON payment_attempts
    FOR EACH ROW EXECUTE FUNCTION protect_payment_origin();
-- Refunds inherit their payment's source via payment_id.
CREATE TRIGGER refund_payment_fixed BEFORE UPDATE OF payment_id ON payment_refunds
    FOR EACH ROW WHEN (OLD.payment_id IS DISTINCT FROM NEW.payment_id)
    EXECUTE FUNCTION reject_inventory_history_rewrite();
