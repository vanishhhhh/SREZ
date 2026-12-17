-- Opt in explicitly per deployment and verified portal. Never backdate a route.
CREATE TABLE crm_export_routes (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 environment text NOT NULL CHECK(environment ~ '^[a-z0-9_-]{1,40}$'),
 brand_id bigint NOT NULL,
 provider text NOT NULL DEFAULT 'bitrix24' CHECK(provider='bitrix24'),
 account_id uuid NOT NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 stopped_at timestamptz,
 FOREIGN KEY(brand_id,provider,account_id) REFERENCES crm_provider_accounts(brand_id,provider,id),
 UNIQUE(id,environment,brand_id,provider,account_id)
);
CREATE UNIQUE INDEX crm_export_active ON crm_export_routes(environment,brand_id) WHERE stopped_at IS NULL;

CREATE FUNCTION crm_export_route_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NOT EXISTS (SELECT FROM crm_connections c JOIN crm_bitrix24_settings s
     ON (s.brand_id,s.connection_id,s.account_id)=(c.brand_id,c.id,c.external_account_id)
     WHERE c.brand_id=NEW.brand_id AND c.external_account_id=NEW.account_id
     AND c.provider='bitrix24' AND c.state='active') THEN
     RAISE EXCEPTION 'inactive export destination';
   END IF;
   NEW.started_at:=clock_timestamp();
   NEW.stopped_at:=NULL;
 ELSE
   IF OLD.stopped_at IS NOT NULL OR NEW.stopped_at IS NULL THEN
     RAISE EXCEPTION 'only stopping a route is allowed';
   END IF;
   NEW:=OLD;
   NEW.stopped_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER crm_export_guard BEFORE INSERT OR UPDATE ON crm_export_routes
 FOR EACH ROW EXECUTE FUNCTION crm_export_route_guard();

ALTER TABLE brand_orders ADD UNIQUE(brand_id,id);
CREATE TABLE crm_order_exports (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 route_id bigint NOT NULL,
 environment text NOT NULL,
 brand_id bigint NOT NULL,
 provider text NOT NULL CHECK(provider='bitrix24'),
 account_id uuid NOT NULL,
 brand_order_id bigint NOT NULL,
 mode text NOT NULL DEFAULT 'preview' CHECK(mode='preview'),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','preview','review')),
 attempts integer NOT NULL DEFAULT 0,
 next_at timestamptz NOT NULL DEFAULT now(),
 lease_until timestamptz,
 version bigint NOT NULL DEFAULT 0,
 deal_id bigint CHECK(deal_id IS NULL),
 reconciliation_result text NOT NULL DEFAULT 'unchecked',
 preview jsonb,
 CHECK((state='running')=(lease_until IS NOT NULL)),
 CHECK((state='preview')=(preview IS NOT NULL)),
 FOREIGN KEY(route_id,environment,brand_id,provider,account_id)
 REFERENCES crm_export_routes(id,environment,brand_id,provider,account_id),
 FOREIGN KEY(brand_id,brand_order_id) REFERENCES brand_orders(brand_id,id),
 UNIQUE(environment,brand_id,provider,account_id,brand_order_id),
 UNIQUE(environment,brand_id,provider,brand_order_id)
);
CREATE INDEX crm_export_pending ON crm_order_exports(environment,brand_id,next_at,id)
 WHERE state IN ('pending','running');
CREATE TABLE crm_export_attempts (
 export_id bigint REFERENCES crm_order_exports(id),
 version bigint NOT NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,
 result text NOT NULL CHECK(result IN ('running','expired','preview','review')),
 PRIMARY KEY(export_id,version)
);
