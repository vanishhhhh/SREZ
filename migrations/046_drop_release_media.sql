ALTER TABLE drops
 ADD COLUMN last_error text CHECK(last_error IN ('inactive_brand','invalid_product','timeout','storage')),
 ADD COLUMN next_attempt_at timestamptz,
 ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count>=0),
 ADD COLUMN cover_media_id bigint UNIQUE,
 ADD UNIQUE(id,brand_id);
CREATE INDEX drop_queue ON drops ((COALESCE(next_attempt_at,release_at)),id) WHERE status='scheduled';
CREATE FUNCTION reset_drop_retry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status<>OLD.status OR NEW.release_at<>OLD.release_at THEN
   NEW.last_error:=NULL;
   NEW.next_attempt_at:=NULL;
   NEW.attempt_count:=0;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reset_drop_retry BEFORE UPDATE OF status,release_at ON drops
 FOR EACH ROW EXECUTE FUNCTION reset_drop_retry();

ALTER TABLE media_assets
 DROP CONSTRAINT media_assets_purpose_check,
 DROP CONSTRAINT media_assets_target_check,
 ADD CONSTRAINT media_assets_purpose_check CHECK(purpose IN ('user_avatar','brand_logo','brand_banner','brand_editorial_image','product_image','drop_cover')),
 ADD CONSTRAINT media_assets_target_check CHECK (COALESCE(
    (purpose='user_avatar' AND target_user_id=initiated_by AND brand_id IS NULL AND product_id IS NULL AND color_id IS NULL)
 OR (purpose IN ('brand_logo','brand_banner','brand_editorial_image','drop_cover') AND target_user_id IS NULL AND brand_id>0 AND product_id IS NULL AND color_id IS NULL)
 OR (purpose='product_image' AND target_user_id IS NULL AND brand_id>0 AND product_id>0 AND color_id>0), false));
-- Keep the original media record and its lifecycle intact. The upload
-- target is immutable and must match both the drop and its brand.
CREATE TABLE drop_cover_targets (
 asset_id bigint PRIMARY KEY REFERENCES media_assets(id),
 drop_id bigint NOT NULL,
 brand_id bigint NOT NULL,
 drop_version bigint NOT NULL CHECK(drop_version>0),
 FOREIGN KEY(drop_id,brand_id) REFERENCES drops(id,brand_id),
 UNIQUE(asset_id,drop_id,brand_id)
);
ALTER TABLE drops ADD FOREIGN KEY(cover_media_id,id,brand_id)
 REFERENCES drop_cover_targets(asset_id,drop_id,brand_id);
ALTER TABLE drop_products
 ADD COLUMN preview_media_id bigint UNIQUE REFERENCES media_assets(id),
 ADD COLUMN preview_url text,
 ADD CHECK(num_nonnulls(preview_media_id,preview_url)<=1),
 ADD CHECK(status='scheduled' OR (preview_media_id IS NULL AND preview_url IS NULL));

-- A teaser pins the same object. It becomes the sole reference only if
-- the original product image is detached while the announcement is live.
CREATE OR REPLACE VIEW media_references AS
 SELECT avatar_media_id AS asset_id,'user_avatar'::text AS purpose,id AS user_id,NULL::bigint AS brand_id,NULL::bigint AS product_id,NULL::bigint AS color_id,NULL::bigint AS image_id FROM users WHERE avatar_media_id IS NOT NULL
 UNION ALL SELECT logo_media_id,'brand_logo',NULL,id,NULL,NULL,NULL FROM brands WHERE logo_media_id IS NOT NULL
 UNION ALL SELECT banner_media_id,'brand_banner',NULL,id,NULL,NULL,NULL FROM brands WHERE banner_media_id IS NOT NULL
 UNION ALL SELECT i.media_id,'product_image',NULL,p.brand_id,c.product_id,c.id,i.id FROM product_color_images i JOIN product_colors c ON c.id=i.product_color_id JOIN products p ON p.id=c.product_id WHERE i.media_id IS NOT NULL
 UNION ALL SELECT asset_id,'brand_editorial_image',NULL,brand_id,NULL,NULL,NULL FROM brand_editorial_media
 UNION ALL SELECT cover_media_id,'drop_cover',NULL,brand_id,NULL,NULL,NULL FROM drops WHERE cover_media_id IS NOT NULL
 UNION ALL SELECT a.id,'product_image',NULL,dp.brand_id,dp.product_id,a.color_id,NULL
 FROM drop_products dp JOIN media_assets a ON a.id=dp.preview_media_id
 WHERE NOT EXISTS (SELECT FROM product_color_images i WHERE i.media_id=a.id);

CREATE FUNCTION check_drop_preview() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status<>'scheduled' THEN
   NEW.preview_media_id:=NULL;
   NEW.preview_url:=NULL;
 ELSIF NEW.preview_media_id IS NOT NULL AND NOT EXISTS (
   SELECT FROM media_assets a JOIN product_color_images i ON i.media_id=a.id
   WHERE a.id=NEW.preview_media_id AND a.purpose='product_image' AND a.state='ready'
     AND a.product_id=NEW.product_id AND a.brand_id=NEW.brand_id
 ) THEN
   RAISE EXCEPTION 'invalid drop teaser' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_drop_preview BEFORE INSERT OR UPDATE ON drop_products FOR EACH ROW EXECUTE FUNCTION check_drop_preview();
CREATE TRIGGER drop_cover_detached AFTER UPDATE OR DELETE ON drops FOR EACH ROW EXECUTE FUNCTION media_detached('cover_media_id');
CREATE TRIGGER drop_preview_detached AFTER UPDATE OR DELETE ON drop_products FOR EACH ROW EXECUTE FUNCTION media_detached('preview_media_id');
CREATE CONSTRAINT TRIGGER drop_cover_binding AFTER INSERT OR UPDATE ON drops DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION media_check_binding('cover_media_id');
CREATE CONSTRAINT TRIGGER drop_preview_binding AFTER INSERT OR UPDATE ON drop_products DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION media_check_binding('preview_media_id');
