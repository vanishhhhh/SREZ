-- Only the disposable PostgreSQL container for this dataset mounts this file.
DO $$ BEGIN
 IF current_database() <> 'srez_payments_sandbox' OR current_user <> 'srez'
    OR current_setting('cluster_name') <> 'srez_platform_market_qa' THEN
   RAISE EXCEPTION 'wrong fixture cluster';
 END IF;
END $$;
CREATE SCHEMA market02_guard;
CREATE TABLE market02_guard.dataset (
    name text PRIMARY KEY CHECK (name='market02-v1'),
    manifest jsonb NOT NULL
);
-- A dependency outside the fixture schema must abort the whole cleanup.
CREATE FUNCTION market02_guard.scope_drop() RETURNS event_trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('market02.clean', true) = 'on' AND EXISTS (
   SELECT 1 FROM pg_event_trigger_dropped_objects()
   WHERE schema_name IS NOT NULL AND schema_name NOT IN ('market02','pg_toast')
 ) THEN RAISE EXCEPTION 'dependency outside market02'; END IF;
END $$;
CREATE EVENT TRIGGER market02_scope_drop ON sql_drop EXECUTE FUNCTION market02_guard.scope_drop();
