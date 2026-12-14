CREATE TABLE product_reviews (
 id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 product_id BIGINT NOT NULL REFERENCES products(id),
 user_id BIGINT NOT NULL REFERENCES users(id),
 rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
 body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(product_id,user_id)
);
CREATE INDEX product_reviews_listing ON product_reviews(product_id,created_at DESC,id DESC);
CREATE INDEX order_items_review_purchase ON order_items(product_id,order_id);
CREATE TABLE review_write_events (
 user_id BIGINT NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX review_write_events_user_time ON review_write_events(user_id,created_at);
