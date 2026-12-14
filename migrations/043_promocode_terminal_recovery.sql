CREATE TABLE order_promocode_recoveries (
 order_id BIGINT PRIMARY KEY REFERENCES orders(id),
 terminal_status TEXT NOT NULL CHECK (terminal_status IN ('cancelled','expired')),
 detected_at TIMESTAMPTZ NOT NULL,
 reason TEXT NOT NULL CHECK (reason = 'ledger_mismatch'),
 expected_discount_kopecks BIGINT NOT NULL CHECK (expected_discount_kopecks > 0),
 expected_net_kopecks BIGINT NOT NULL CHECK (expected_net_kopecks > 0),
 expected_brand_discounts JSONB NOT NULL CHECK (jsonb_typeof(expected_brand_discounts) = 'object'),
 observed_ledger JSONB NOT NULL CHECK (jsonb_typeof(observed_ledger) = 'array')
);

-- Record the pre-release state from PostgreSQL under the parent lock. A
-- recovery cannot be requested for an intact order or for damaged amounts.
CREATE FUNCTION snapshot_promo_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE;
BEGIN
 IF TG_OP <> 'INSERT' THEN
  RAISE EXCEPTION 'immutable promocode recovery evidence' USING ERRCODE='23514';
 END IF;
 SELECT * INTO o FROM orders WHERE id=NEW.order_id FOR UPDATE;
 IF NOT FOUND OR o.status<>'unpaid' OR o.promo_discount_kopecks<=0 OR
    promo_order_balanced(o.id,'held') IS TRUE OR
    (SELECT SUM(i.discount_kopecks) FROM order_items i WHERE i.order_id=o.id)
      IS DISTINCT FROM o.promo_discount_kopecks OR
    (SELECT SUM(i.subtotal_kopecks-i.discount_kopecks) FROM order_items i WHERE i.order_id=o.id)
      IS DISTINCT FROM o.total_kopecks THEN
  RAISE EXCEPTION 'order is ineligible for terminal promo recovery' USING ERRCODE='23514';
 END IF;
 NEW.detected_at := clock_timestamp();
 NEW.reason := 'ledger_mismatch';
 NEW.expected_discount_kopecks := o.promo_discount_kopecks;
 NEW.expected_net_kopecks := o.total_kopecks;
 SELECT jsonb_object_agg(brand_id,discount) INTO NEW.expected_brand_discounts
 FROM (SELECT i.brand_id, SUM(i.discount_kopecks) AS discount FROM order_items i
       WHERE i.order_id=o.id GROUP BY i.brand_id HAVING SUM(i.discount_kopecks)>0) brands;
 SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.brand_id),'[]'::jsonb)
 INTO NEW.observed_ledger FROM order_promocode_redemptions r WHERE r.order_id=o.id;
 RETURN NEW;
END $$;
CREATE TRIGGER promo_recovery_snapshot BEFORE INSERT OR UPDATE OR DELETE ON order_promocode_recoveries
 FOR EACH ROW EXECUTE FUNCTION snapshot_promo_recovery();

CREATE OR REPLACE FUNCTION verify_promo_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target BIGINT; lifecycle TEXT; recovery_status TEXT;
BEGIN
 IF TG_TABLE_NAME='orders' THEN target := NEW.id;
 ELSE target := NEW.order_id; END IF;
 IF TG_TABLE_NAME='order_items' THEN
  IF NEW.discount_kopecks=0 AND NOT EXISTS (SELECT 1 FROM orders WHERE id=target AND promo_discount_kopecks>0) THEN
   RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM order_promocode_recoveries WHERE order_id=target) THEN
   RAISE EXCEPTION 'recovered order lines are immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 SELECT status INTO lifecycle FROM orders WHERE id=target;
 SELECT terminal_status INTO recovery_status FROM order_promocode_recoveries WHERE order_id=target;
 IF FOUND THEN
  IF lifecycle IS DISTINCT FROM recovery_status OR EXISTS (
   SELECT 1 FROM order_promocode_redemptions WHERE order_id=target AND state='held'
  ) OR EXISTS (
   SELECT 1 FROM order_reservations WHERE order_id=target AND released_at IS NULL AND consumed_at IS NULL
  ) OR EXISTS (
   SELECT 1 FROM order_items i JOIN inventory_obligations io ON io.order_item_id=i.id
   WHERE i.order_id=target AND io.state='held'
  ) THEN
   RAISE EXCEPTION 'terminal promo recovery requires closed order and released holds' USING ERRCODE='23514';
  END IF;
 ELSIF promo_order_balanced(target,CASE lifecycle WHEN 'paid' THEN 'consumed' WHEN 'unpaid' THEN 'held' ELSE 'released' END)
    IS DISTINCT FROM TRUE THEN
  RAISE EXCEPTION 'discounted order and ledger disagree' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER promo_recovery_verify AFTER INSERT ON order_promocode_recoveries
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_promo_order();

CREATE OR REPLACE FUNCTION guard_promo_redemption() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE recovery_status TEXT;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.state='held' AND NOT EXISTS (
   SELECT 1 FROM order_promocode_recoveries WHERE order_id=NEW.order_id
  ) AND EXISTS (SELECT 1 FROM promocodes p WHERE p.id=NEW.promocode_id
   AND p.brand_id=NEW.brand_id AND p.terms_locked_at IS NOT NULL AND p.revision=NEW.promo_revision) THEN
   RETURN NEW;
  END IF;
 ELSIF TG_OP='UPDATE' THEN
  SELECT terminal_status INTO recovery_status FROM order_promocode_recoveries WHERE order_id=OLD.order_id;
  IF OLD.state='held' AND NEW.state IN ('consumed','released') AND
   (recovery_status IS NULL OR (NEW.state='released' AND NEW.settlement_reason='order_'||recovery_status)) AND
   (to_jsonb(OLD)-'state'-'settled_at'-'settlement_reason')=(to_jsonb(NEW)-'state'-'settled_at'-'settlement_reason') THEN
   RETURN NEW;
  END IF;
 END IF;
 RAISE EXCEPTION 'invalid redemption transition' USING ERRCODE='23514';
END $$;
