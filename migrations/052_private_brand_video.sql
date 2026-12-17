ALTER TABLE media_assets
 DROP CONSTRAINT media_assets_purpose_check,
 DROP CONSTRAINT media_assets_target_check,
 ADD CONSTRAINT media_assets_purpose_check CHECK(purpose IN ('user_avatar','brand_logo','brand_banner','brand_editorial_image','product_image','drop_cover','brand_campaign_video')),
 ADD CONSTRAINT media_assets_target_check CHECK (COALESCE(
    (purpose='user_avatar' AND target_user_id=initiated_by AND brand_id IS NULL AND product_id IS NULL AND color_id IS NULL)
 OR (purpose IN ('brand_logo','brand_banner','brand_editorial_image','drop_cover','brand_campaign_video') AND target_user_id IS NULL AND brand_id>0 AND product_id IS NULL AND color_id IS NULL)
 OR (purpose='product_image' AND target_user_id IS NULL AND brand_id>0 AND product_id>0 AND color_id>0), false));

ALTER TABLE media_assets
 DROP CONSTRAINT media_assets_mime_check,
 ADD CONSTRAINT media_assets_mime_check CHECK (
    CASE WHEN purpose='brand_campaign_video' THEN mime='video/webm' AND size_bytes<=5242880
         ELSE mime IN ('image/jpeg','image/png') END);
ALTER TABLE media_upload_requests
 DROP CONSTRAINT media_upload_requests_expected_mime_check,
 ADD CONSTRAINT media_upload_requests_expected_mime_check
 CHECK (expected_mime IN ('image/jpeg','image/png','image/webp','video/webm'));

-- Keep video out of the image library and its page FK. This is a private
-- staging binding, with the same deferred ownership and detach checks.
CREATE TABLE brand_campaign_videos (
 asset_id bigint PRIMARY KEY REFERENCES media_assets(id),
 brand_id bigint NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
 retain_until timestamptz NOT NULL DEFAULT now()+interval '7 days'
);
CREATE INDEX brand_campaign_videos_expiry ON brand_campaign_videos(retain_until,asset_id);
CREATE INDEX brand_campaign_videos_brand ON brand_campaign_videos(brand_id);
CREATE TRIGGER campaign_video_detached AFTER UPDATE OR DELETE ON brand_campaign_videos
 FOR EACH ROW EXECUTE FUNCTION media_detached('asset_id');
CREATE CONSTRAINT TRIGGER campaign_video_binding AFTER INSERT OR UPDATE ON brand_campaign_videos
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION media_check_binding('asset_id');

CREATE OR REPLACE VIEW media_references AS
 SELECT avatar_media_id AS asset_id,'user_avatar'::text AS purpose,id AS user_id,NULL::bigint AS brand_id,NULL::bigint AS product_id,NULL::bigint AS color_id,NULL::bigint AS image_id FROM users WHERE avatar_media_id IS NOT NULL
 UNION ALL SELECT logo_media_id,'brand_logo',NULL,id,NULL,NULL,NULL FROM brands WHERE logo_media_id IS NOT NULL
 UNION ALL SELECT banner_media_id,'brand_banner',NULL,id,NULL,NULL,NULL FROM brands WHERE banner_media_id IS NOT NULL
 UNION ALL SELECT i.media_id,'product_image',NULL,p.brand_id,c.product_id,c.id,i.id FROM product_color_images i JOIN product_colors c ON c.id=i.product_color_id JOIN products p ON p.id=c.product_id WHERE i.media_id IS NOT NULL
 UNION ALL SELECT asset_id,'brand_editorial_image',NULL,brand_id,NULL,NULL,NULL FROM brand_editorial_media
 UNION ALL SELECT cover_media_id,'drop_cover',NULL,brand_id,NULL,NULL,NULL FROM drops WHERE cover_media_id IS NOT NULL
 UNION ALL SELECT a.id,'product_image',NULL,dp.brand_id,dp.product_id,a.color_id,NULL
 FROM drop_products dp JOIN media_assets a ON a.id=dp.preview_media_id
 WHERE NOT EXISTS (SELECT FROM product_color_images i WHERE i.media_id=a.id)
 UNION ALL SELECT asset_id,'brand_campaign_video',NULL,brand_id,NULL,NULL,NULL FROM brand_campaign_videos;
