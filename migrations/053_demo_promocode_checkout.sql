CREATE OR REPLACE FUNCTION guard_promo_order_sandbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT NEW.payment_sandbox OR NOT NEW.is_demo OR NOT EXISTS (
   SELECT 1 FROM deployment_mode WHERE singleton AND (
     (current_database()='srez_payments_sandbox' AND NOT demo)
     OR (current_database()='srez' AND demo)
   ) FOR SHARE
 ) THEN
  RAISE EXCEPTION 'discounted checkout requires test payments' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
