CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
                WHERE e.extname = 'pg_trgm' AND n.nspname = 'public') THEN
  RAISE EXCEPTION 'pg_trgm must be installed in the public schema';
 END IF;
END $$;

ALTER TABLE products ADD COLUMN search_category text GENERATED ALWAYS AS (
 category || ' ' || CASE category
   WHEN 'tshirt' THEN 'футболка' WHEN 'hoodie' THEN 'худи толстовка' WHEN 'pants' THEN 'брюки штаны'
   WHEN 'outerwear' THEN 'верхняя одежда' WHEN 'footwear' THEN 'обувь'
   WHEN 'accessories' THEN 'аксессуары' WHEN 'other' THEN 'другое' ELSE '' END
) STORED;
ALTER TABLE products ADD COLUMN search_ru tsvector GENERATED ALWAYS AS (
 setweight(to_tsvector('russian'::regconfig, name), 'A') ||
 setweight(to_tsvector('russian'::regconfig, category || ' ' || CASE category
   WHEN 'tshirt' THEN 'футболка' WHEN 'hoodie' THEN 'худи толстовка' WHEN 'pants' THEN 'брюки штаны'
   WHEN 'outerwear' THEN 'верхняя одежда' WHEN 'footwear' THEN 'обувь'
   WHEN 'accessories' THEN 'аксессуары' WHEN 'other' THEN 'другое' ELSE '' END), 'B') ||
 setweight(to_tsvector('russian'::regconfig, description), 'C')
) STORED;
ALTER TABLE products ADD COLUMN search_en tsvector GENERATED ALWAYS AS (
 setweight(to_tsvector('english'::regconfig, name), 'A') ||
 setweight(to_tsvector('english'::regconfig, category), 'B') ||
 setweight(to_tsvector('english'::regconfig, description), 'C')
) STORED;
CREATE INDEX products_search_ru ON products USING gin(search_ru) WHERE status = 'published';
CREATE INDEX products_search_en ON products USING gin(search_en) WHERE status = 'published';
CREATE INDEX products_name_trgm ON products USING gin(lower(name) gin_trgm_ops) WHERE status = 'published';
CREATE INDEX products_description_trgm ON products USING gin(lower(description) gin_trgm_ops) WHERE status = 'published';
CREATE INDEX products_category_trgm ON products USING gin(lower(search_category) gin_trgm_ops) WHERE status = 'published';
CREATE INDEX brands_name_trgm ON brands USING gin(lower(name) gin_trgm_ops) WHERE status = 'active';
CREATE INDEX brands_name_ru ON brands USING gin(to_tsvector('russian'::regconfig, name)) WHERE status = 'active';
CREATE INDEX brands_name_en ON brands USING gin(to_tsvector('english'::regconfig, name)) WHERE status = 'active';
