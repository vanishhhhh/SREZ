ALTER TABLE orders
 ADD COLUMN promo_discount_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (promo_discount_kopecks >= 0),
 ADD UNIQUE (id,user_id),
 ADD CHECK (promo_discount_kopecks=0 OR payment_sandbox);
ALTER TABLE order_items ADD COLUMN discount_kopecks BIGINT NOT NULL DEFAULT 0
 CHECK (discount_kopecks BETWEEN 0 AND subtotal_kopecks);

CREATE FUNCTION guard_promo_order_sandbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_database()<>'srez_payments_sandbox' OR
    NOT EXISTS (SELECT 1 FROM deployment_mode WHERE singleton AND NOT demo) THEN
  RAISE EXCEPTION 'discounted checkout requires isolated sandbox' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER promo_order_sandbox BEFORE INSERT ON orders
 FOR EACH ROW WHEN (NEW.promo_discount_kopecks>0) EXECUTE FUNCTION guard_promo_order_sandbox();

CREATE TABLE cart_promocodes (
 user_id BIGINT NOT NULL REFERENCES users(id),
 brand_id BIGINT NOT NULL,
 promocode_id BIGINT NOT NULL,
 PRIMARY KEY (user_id,brand_id),
 FOREIGN KEY (promocode_id,brand_id) REFERENCES promocodes(id,brand_id)
);

CREATE TABLE order_promocode_redemptions (
 order_id BIGINT NOT NULL,
 brand_id BIGINT NOT NULL,
 buyer_id BIGINT NOT NULL,
 promocode_id BIGINT NOT NULL,
 promo_revision BIGINT NOT NULL CHECK (promo_revision>0),
 code TEXT COLLATE "C" NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'),
 conditions JSONB NOT NULL CHECK (jsonb_typeof(conditions)='object'),
 first_purchase_only BOOLEAN NOT NULL,
 eligible_gross_kopecks BIGINT NOT NULL,
 discount_kopecks BIGINT NOT NULL CHECK (discount_kopecks>0 AND discount_kopecks<=eligible_gross_kopecks),
 state TEXT NOT NULL DEFAULT 'held',
 held_at TIMESTAMPTZ NOT NULL,
 settled_at TIMESTAMPTZ,
 settlement_reason TEXT,
 PRIMARY KEY (order_id,brand_id),
 FOREIGN KEY (order_id,brand_id) REFERENCES brand_orders(order_id,brand_id),
 FOREIGN KEY (order_id,buyer_id) REFERENCES orders(id,user_id),
 FOREIGN KEY (promocode_id,brand_id) REFERENCES promocodes(id,brand_id),
 CHECK (((state='held' AND settled_at IS NULL AND settlement_reason IS NULL) OR
       (state='consumed' AND settled_at>=held_at AND settlement_reason='capture') OR
       (state='released' AND settled_at>=held_at AND settlement_reason IN ('order_cancelled','order_expired'))) IS TRUE)
);
CREATE INDEX order_promocode_quota ON order_promocode_redemptions(promocode_id,buyer_id)
 WHERE state IN ('held','consumed');
CREATE INDEX order_promocode_buyer ON order_promocode_redemptions(buyer_id,order_id);
CREATE INDEX order_promocode_first_hold ON order_promocode_redemptions(buyer_id,brand_id)
 WHERE first_purchase_only AND state='held';

CREATE TABLE promocode_checkout_requests (
 buyer_id BIGINT NOT NULL,
 request_key TEXT COLLATE "C" NOT NULL CHECK (request_key ~ '^[A-Za-z0-9._:-]{16,128}$'),
 request_hash BYTEA NOT NULL CHECK (octet_length(request_hash)=32),
 order_id BIGINT NOT NULL UNIQUE,
 PRIMARY KEY (buyer_id,request_key),
 FOREIGN KEY (order_id,buyer_id) REFERENCES orders(id,user_id)
);

CREATE TABLE promocode_apply_budgets (
 budget_key TEXT NOT NULL,
 window_start TIMESTAMPTZ NOT NULL,
 used INT NOT NULL CHECK (used BETWEEN 1 AND 120),
 PRIMARY KEY (budget_key,window_start)
);
CREATE INDEX promocode_apply_windows ON promocode_apply_budgets(window_start);

CREATE FUNCTION guard_promo_redemption() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.state='held' AND EXISTS (SELECT 1 FROM promocodes p WHERE p.id=NEW.promocode_id
   AND p.brand_id=NEW.brand_id AND p.terms_locked_at IS NOT NULL AND p.revision=NEW.promo_revision) THEN
   RETURN NEW;
  END IF;
 ELSIF TG_OP='UPDATE' THEN
  IF OLD.state='held' AND NEW.state IN ('consumed','released') AND
   (to_jsonb(OLD)-'state'-'settled_at'-'settlement_reason')=(to_jsonb(NEW)-'state'-'settled_at'-'settlement_reason') THEN RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'invalid redemption transition' USING ERRCODE='23514';
END $$;
CREATE TRIGGER promo_redemption_transition BEFORE INSERT OR UPDATE OR DELETE ON order_promocode_redemptions
 FOR EACH ROW EXECUTE FUNCTION guard_promo_redemption();

-- Undiscounted legacy rows retain their existing contract.
CREATE FUNCTION promo_order_balanced(target BIGINT, expected_state TEXT) RETURNS BOOLEAN
 LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN o.promo_discount_kopecks=0 THEN
    NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.discount_kopecks>0)
    AND NOT EXISTS (SELECT 1 FROM order_promocode_redemptions r WHERE r.order_id=o.id)
 ELSE
    (SELECT SUM(i.subtotal_kopecks-i.discount_kopecks) FROM order_items i WHERE i.order_id=o.id)=o.total_kopecks
    AND (SELECT SUM(i.discount_kopecks) FROM order_items i WHERE i.order_id=o.id)=o.promo_discount_kopecks
    AND (SELECT SUM(i.subtotal_kopecks) FROM order_items i WHERE i.order_id=o.id)<=9223372036854775807
    AND NOT EXISTS (
     SELECT 1 FROM
      (SELECT i.brand_id, SUM(i.discount_kopecks) AS discount FROM order_items i
       WHERE i.order_id=o.id GROUP BY i.brand_id HAVING SUM(i.discount_kopecks)>0) lines
     FULL JOIN (SELECT brand_id, discount_kopecks, state FROM order_promocode_redemptions WHERE order_id=o.id) r
        USING (brand_id)
     WHERE lines.discount IS DISTINCT FROM r.discount_kopecks OR r.state IS DISTINCT FROM expected_state)
 END FROM orders o WHERE o.id=target
$$;

CREATE FUNCTION verify_promo_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target BIGINT; lifecycle TEXT;
BEGIN
 IF TG_TABLE_NAME='orders' THEN target := NEW.id;
 ELSE target := NEW.order_id; END IF;
 IF TG_TABLE_NAME='order_items' THEN
  IF NEW.discount_kopecks=0 AND NOT EXISTS (SELECT 1 FROM orders WHERE id=target AND promo_discount_kopecks>0) THEN
   RETURN NULL;
  END IF;
 END IF;
 SELECT status INTO lifecycle FROM orders WHERE id=target;
 IF promo_order_balanced(target,CASE lifecycle WHEN 'paid' THEN 'consumed' WHEN 'unpaid' THEN 'held' ELSE 'released' END)
    IS DISTINCT FROM TRUE THEN
  RAISE EXCEPTION 'discounted order and ledger disagree' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER promo_order_verify AFTER INSERT OR UPDATE ON orders
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.promo_discount_kopecks>0) EXECUTE FUNCTION verify_promo_order();
CREATE CONSTRAINT TRIGGER promo_lines_verify AFTER INSERT ON order_items
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_promo_order();
CREATE CONSTRAINT TRIGGER promo_ledger_verify AFTER INSERT OR UPDATE ON order_promocode_redemptions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_promo_order();

CREATE FUNCTION protect_promo_order_amount() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.promo_discount_kopecks IS DISTINCT FROM OLD.promo_discount_kopecks OR
    (OLD.promo_discount_kopecks>0 AND NEW.total_kopecks IS DISTINCT FROM OLD.total_kopecks) THEN
  RAISE EXCEPTION 'discounted order pricing is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER promo_order_amount_fixed BEFORE UPDATE ON orders
 FOR EACH ROW EXECUTE FUNCTION protect_promo_order_amount();

CREATE FUNCTION protect_promo_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM orders WHERE id=OLD.order_id AND promo_discount_kopecks>0) THEN
  RAISE EXCEPTION 'discounted order lines are immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.discount_kopecks<>0 OR EXISTS (SELECT 1 FROM orders WHERE id=NEW.order_id AND promo_discount_kopecks>0) THEN
  RAISE EXCEPTION 'discounted order lines are immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER promo_order_line_fixed BEFORE UPDATE OR DELETE ON order_items
 FOR EACH ROW EXECUTE FUNCTION protect_promo_order_line();
