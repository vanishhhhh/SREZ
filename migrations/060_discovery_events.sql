CREATE TABLE discovery_events (
 event_id uuid NOT NULL DEFAULT gen_random_uuid(),
 event_type text NOT NULL,
 schema_version smallint NOT NULL DEFAULT 1 CHECK(schema_version=1),
 server_received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 occurred_at timestamptz NOT NULL,
 product_id bigint NOT NULL CHECK(product_id>0),
 user_id bigint REFERENCES users(id) ON DELETE CASCADE,
 guest_id uuid,
 request_id uuid NOT NULL DEFAULT gen_random_uuid(),
 source text NOT NULL,
 position integer CHECK(position BETWEEN 1 AND 10000000),
 sort_mode text CHECK(sort_mode IN ('recommended','relevance','id_asc','price_asc','price_desc','newest','oldest')),
 ranking_profile text,
 trust text NOT NULL,
 environment text NOT NULL CHECK(environment IN ('non_live','unclassified')),
 PRIMARY KEY (trust,event_id),
 CHECK ((user_id IS NULL) <> (guest_id IS NULL)),
 CHECK (ranking_profile IS NOT DISTINCT FROM CASE WHEN sort_mode='recommended' THEN 'v1-e60' END),
 CHECK (
  (trust='server' AND user_id IS NOT NULL AND source='shopping' AND position IS NULL AND sort_mode IS NULL
    AND event_type IN ('favorite_added','favorite_removed','cart_added','cart_removed'))
  OR
  (trust='client' AND event_type IN ('product_impression','product_click','product_view') AND
   ((source='direct' AND event_type='product_view' AND position IS NULL AND sort_mode IS NULL)
    OR (source IN ('catalog','search') AND position IS NOT NULL AND sort_mode IS NOT NULL AND
       (sort_mode<>'relevance' OR source='search'))))
 )
);
CREATE UNIQUE INDEX discovery_client_once ON discovery_events(user_id,guest_id,request_id,product_id,event_type)
 NULLS NOT DISTINCT WHERE trust='client';
CREATE INDEX discovery_retention ON discovery_events(server_received_at);
CREATE INDEX discovery_product_time ON discovery_events(product_id,server_received_at);
CREATE INDEX discovery_user_time ON discovery_events(user_id,server_received_at) WHERE user_id IS NOT NULL;
REVOKE ALL ON discovery_events FROM PUBLIC;
CREATE FUNCTION discovery_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'discovery events are immutable';
END $$;
CREATE TRIGGER discovery_append_only BEFORE UPDATE ON discovery_events FOR EACH ROW EXECUTE FUNCTION discovery_no_update();
