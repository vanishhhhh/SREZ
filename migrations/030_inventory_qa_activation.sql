CREATE FUNCTION inventory_qa_activation_allowed() RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT current_database() = 'srez_inventory_qa'
       AND EXISTS (
           SELECT 1 FROM pg_roles actor, pg_roles gate
           WHERE actor.rolname = session_user AND NOT actor.rolsuper
             AND gate.rolname = 'srez_inventory_activation_qa' AND NOT gate.rolcanlogin
             AND pg_has_role(actor.oid, gate.oid, 'MEMBER')
       )
       AND EXISTS (SELECT 1 FROM deployment_mode WHERE singleton AND NOT demo);
$$;

CREATE FUNCTION guard_inventory_qa_activation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.activated_at IS NOT NULL THEN
            IF NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN
                RAISE EXCEPTION 'inventory activation is permanent' USING ERRCODE = '23514';
            END IF;
            RETURN NEW;
        END IF;
    END IF;
    IF NEW.activated_at IS NOT NULL AND (
        NOT inventory_qa_activation_allowed()
        OR current_setting('srez.inventory_activation', true) IS DISTINCT FROM 'qa'
    ) THEN
        RAISE EXCEPTION 'inventory activation is unavailable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

ALTER TABLE inventory_balances DROP CONSTRAINT inventory_phase_4a_no_activation;
CREATE TRIGGER inventory_qa_activation_guard BEFORE INSERT OR UPDATE OF activated_at
    ON inventory_balances FOR EACH ROW EXECUTE FUNCTION guard_inventory_qa_activation();
