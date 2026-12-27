-- Existing brands, including drafts, may already have been active. Do not
-- grant a fresh discovery window on their next activation.
ALTER TABLE brands ADD COLUMN first_activated_at timestamptz,
 ADD COLUMN activation_history_known boolean NOT NULL DEFAULT false;
ALTER TABLE brands ALTER COLUMN activation_history_known SET DEFAULT true;

CREATE FUNCTION remember_brand_activation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   NEW.activation_history_known := OLD.activation_history_known;
   NEW.first_activated_at := OLD.first_activated_at;
 ELSE
   NEW.activation_history_known := true;
   NEW.first_activated_at := NULL;
 END IF;
 IF NEW.activation_history_known AND NEW.status='active' AND NEW.first_activated_at IS NULL THEN
   NEW.first_activated_at := statement_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER remember_brand_activation BEFORE INSERT OR UPDATE ON brands
 FOR EACH ROW EXECUTE FUNCTION remember_brand_activation();

ALTER TABLE products ADD COLUMN first_published_at timestamptz;
-- Only drop-eligible drafts are guaranteed never to have been published.
-- Preserve actual historical releases, otherwise use the conservative lower bound.
UPDATE products p SET first_published_at=coalesce((
 SELECT min(d.released_at) FROM drop_products dp JOIN drops d ON d.id=dp.drop_id
 WHERE dp.product_id=p.id AND d.released_at IS NOT NULL), p.created_at)
 WHERE NOT EXISTS (SELECT FROM drop_eligible_products e WHERE e.product_id=p.id);

CREATE FUNCTION remember_product_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   NEW.first_published_at := OLD.first_published_at;
 ELSE
   NEW.first_published_at := NULL;
 END IF;
 IF NEW.status='published' AND NEW.first_published_at IS NULL THEN
   NEW.first_published_at := statement_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER remember_product_publication BEFORE INSERT OR UPDATE ON products
 FOR EACH ROW EXECUTE FUNCTION remember_product_publication();
CREATE INDEX products_publication_order ON products(first_published_at,id) WHERE status='published';

-- Fingerprint normalized product images, never the caller's filename or asset ID.
ALTER TABLE media_assets ADD COLUMN image_digest bytea CHECK(octet_length(image_digest)=32);
