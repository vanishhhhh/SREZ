ALTER TABLE orders ADD COLUMN payment_sandbox BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN paid_at TIMESTAMPTZ;
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('unpaid','cancelled','expired','paid'));
ALTER TABLE orders DROP CONSTRAINT orders_cancellation_check;
ALTER TABLE orders ADD CONSTRAINT orders_lifecycle_check CHECK (
    cancel_before = created_at + INTERVAL '15 minutes' AND
    ((status='unpaid' AND cancelled_at IS NULL AND expired_at IS NULL AND paid_at IS NULL) OR
     (status='cancelled' AND cancelled_at>=created_at AND cancelled_at<cancel_before AND cancelled_at IS NOT NULL AND expired_at IS NULL AND paid_at IS NULL) OR
     (status='expired' AND expired_at>=cancel_before AND expired_at IS NOT NULL AND cancelled_at IS NULL AND paid_at IS NULL) OR
     (status='paid' AND payment_sandbox AND paid_at>=created_at AND paid_at<cancel_before AND paid_at IS NOT NULL AND cancelled_at IS NULL AND expired_at IS NULL))
);
ALTER TABLE orders ADD UNIQUE (id, payment_sandbox);
ALTER TABLE order_reservations ADD COLUMN consumed_at TIMESTAMPTZ CHECK (consumed_at IS NULL OR (consumed_at>=reserved_at AND released_at IS NULL));
DROP INDEX order_reservations_active_variant;
CREATE INDEX order_reservations_active_variant ON order_reservations(product_variant_id)
    WHERE released_at IS NULL AND consumed_at IS NULL;

CREATE TABLE payment_attempts (
    id TEXT PRIMARY KEY CHECK (length(id)=32),
    order_id BIGINT NOT NULL,
    test BOOLEAN NOT NULL DEFAULT TRUE CHECK (test),
    amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks>0),
    currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency='RUB'),
    provider TEXT NOT NULL DEFAULT 'yookassa' CHECK (provider='yookassa'),
    provider_id TEXT UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('creating','pending','waiting_for_capture','succeeded','late_succeeded','canceled','manual_review')),
    return_url TEXT NOT NULL,
    redirect_url TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    webhook_hint_at TIMESTAMPTZ,
    next_check_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(order_id,test) REFERENCES orders(id,payment_sandbox)
);
CREATE UNIQUE INDEX one_payable_attempt_per_order ON payment_attempts(order_id) WHERE status <> 'canceled';
CREATE INDEX payment_attempts_due ON payment_attempts(next_check_at,id) WHERE status IN ('creating','pending','waiting_for_capture');

CREATE TABLE payment_refunds (
    id TEXT PRIMARY KEY CHECK (length(id)<=64),
    payment_id TEXT NOT NULL REFERENCES payment_attempts(id),
    amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks>0),
    requested_amount BIGINT CHECK (requested_amount>=0),
    currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency='RUB'),
    provider_id TEXT UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('creating','pending','succeeded','canceled','manual_review')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    webhook_hint_at TIMESTAMPTZ,
    next_check_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX payment_refunds_due ON payment_refunds(next_check_at,id) WHERE status IN ('creating','pending');

CREATE TABLE payment_operations (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id TEXT NOT NULL REFERENCES payment_attempts(id),
    refund_id TEXT REFERENCES payment_refunds(id),
    operation TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
