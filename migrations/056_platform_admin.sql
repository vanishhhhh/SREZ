-- No grants on install. Only a separate administrative DB session assigns a role.
CREATE TABLE platform_roles (
    user_id bigint PRIMARY KEY REFERENCES users(id),
    role text NOT NULL CHECK (role IN
        ('platform_admin','platform_viewer','finance_operator','finance_approver')),
    granted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE platform_role_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL,
    role text NOT NULL,
    action text NOT NULL CHECK (action IN ('grant','revoke')),
    db_actor name NOT NULL DEFAULT session_user,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION platform_role_change() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF NOT EXISTS (SELECT FROM users WHERE id=NEW.user_id AND email_verified_at IS NOT NULL)
           OR EXISTS (SELECT FROM brand_memberships WHERE user_id=NEW.user_id AND role='owner' AND status='active')
        THEN RAISE EXCEPTION 'ineligible platform account' USING ERRCODE='23514';
        END IF;
        -- A session established before elevation must not acquire staff powers.
        UPDATE auth_sessions SET revoked_at=clock_timestamp()
            WHERE user_id=NEW.user_id AND revoked_at IS NULL;
        INSERT INTO platform_role_audit(user_id,role,action) VALUES(NEW.user_id,NEW.role,'grant');
    ELSE
        INSERT INTO platform_role_audit(user_id,role,action) VALUES(OLD.user_id,OLD.role,'revoke');
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER platform_role_changes AFTER INSERT OR DELETE ON platform_roles
    FOR EACH ROW EXECUTE FUNCTION platform_role_change();
-- Reassignment must go through revoke + grant to retain both events.
CREATE TRIGGER platform_roles_no_rewrite BEFORE UPDATE OR TRUNCATE ON platform_roles
    FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();
CREATE TRIGGER platform_role_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON platform_role_audit
    FOR EACH STATEMENT EXECUTE FUNCTION reject_inventory_history_rewrite();
REVOKE ALL ON platform_roles, platform_role_audit FROM PUBLIC;
CREATE INDEX platform_orders_created ON orders(created_at, id);
CREATE INDEX platform_payment_history ON payment_operations(payment_id, created_at, id);
