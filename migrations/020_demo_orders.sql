ALTER TABLE orders ADD COLUMN is_demo BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE orders SET is_demo = TRUE WHERE payment_sandbox;
CREATE TABLE deployment_mode (singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton), demo BOOLEAN NOT NULL DEFAULT FALSE);
INSERT INTO deployment_mode(singleton, demo) VALUES (TRUE, FALSE);

CREATE FUNCTION protect_demo_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.is_demo AND NOT NEW.is_demo THEN
        RAISE EXCEPTION 'demo order classification is permanent';
    END IF;
    IF (SELECT demo FROM deployment_mode WHERE singleton) THEN
        NEW.is_demo := TRUE;
        NEW.payment_sandbox := TRUE;
    END IF;
    IF NEW.payment_sandbox THEN
        NEW.is_demo := TRUE;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER orders_demo_classification BEFORE INSERT OR UPDATE ON orders
    FOR EACH ROW EXECUTE FUNCTION protect_demo_order();
