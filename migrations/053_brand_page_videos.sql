-- A video has one owner and up to two independent snapshot references.
ALTER TABLE brand_campaign_videos ADD UNIQUE (brand_id,asset_id);
CREATE TABLE brand_page_videos (
 brand_id bigint NOT NULL REFERENCES brand_pages(brand_id) ON DELETE CASCADE,
 published boolean NOT NULL,
 asset_id bigint NOT NULL,
 PRIMARY KEY (brand_id,published),
 FOREIGN KEY (brand_id,asset_id) REFERENCES brand_campaign_videos(brand_id,asset_id)
);
CREATE INDEX brand_page_videos_asset ON brand_page_videos(asset_id);
