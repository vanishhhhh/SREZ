CREATE FUNCTION promo_test_database(is_demo_mode boolean) RETURNS boolean
LANGUAGE sql STABLE AS $$
 SELECT (current_database()='srez_payments_sandbox' AND NOT is_demo_mode)
     OR (current_database()='srez' AND is_demo_mode)
$$;

CREATE OR REPLACE FUNCTION guard_promo_order_sandbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT NEW.payment_sandbox OR NOT NEW.is_demo OR NOT EXISTS (
   SELECT 1 FROM deployment_mode WHERE singleton AND promo_test_database(demo) FOR SHARE
 ) THEN
  RAISE EXCEPTION 'discounted checkout requires test payments' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
