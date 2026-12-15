-- Historical drafts have no publication history in the legacy schema.
-- Only new drafts have provable eligibility. Returning to draft never restores it.
CREATE TABLE drop_eligible_products (
 product_id bigint PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE
);

CREATE FUNCTION track_drop_eligibility() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.status='draft' THEN
   INSERT INTO drop_eligible_products VALUES (NEW.id);
 ELSIF NEW.status<>'draft' THEN
   DELETE FROM drop_eligible_products WHERE product_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER track_drop_eligibility AFTER INSERT OR UPDATE OF status ON products
 FOR EACH ROW EXECUTE FUNCTION track_drop_eligibility();

CREATE TABLE drops (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 brand_id bigint NOT NULL REFERENCES brands,
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
 description text NOT NULL CHECK(length(description)<=4000),
 slug text NOT NULL UNIQUE CHECK(length(slug)<=80 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
 use_banner boolean NOT NULL,
 release_at timestamptz NOT NULL,
 status text NOT NULL CHECK(status IN ('draft','scheduled','cancelled','released','archived')),
 version bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 released_at timestamptz,
 CHECK ((released_at IS NOT NULL)=(status IN ('released','archived'))),
 CHECK (released_at>=release_at),
 UNIQUE(id,brand_id,status)
);
CREATE INDEX drops_due ON drops(status,release_at,id);
CREATE INDEX drops_brand ON drops(brand_id,release_at,id);
CREATE TABLE drop_products (
 drop_id bigint NOT NULL,
 brand_id bigint NOT NULL,
 status text NOT NULL,
 product_id bigint NOT NULL,
 reserved_id bigint GENERATED ALWAYS AS
   (CASE WHEN status IN ('draft','scheduled') THEN product_id END) STORED,
 CONSTRAINT drop_guard FOREIGN KEY(reserved_id) REFERENCES drop_eligible_products(product_id),
 FOREIGN KEY(product_id,brand_id) REFERENCES products(id,brand_id),
 position smallint NOT NULL CHECK(position BETWEEN 1 AND 50),
 preview_name text NOT NULL,
 FOREIGN KEY(drop_id,brand_id,status) REFERENCES drops(id,brand_id,status) ON UPDATE CASCADE,
 PRIMARY KEY(drop_id,product_id),
 UNIQUE(drop_id,position)
);
CREATE UNIQUE INDEX drop_reservation ON drop_products(reserved_id) WHERE reserved_id IS NOT NULL;
