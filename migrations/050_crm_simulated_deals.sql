-- Only new, explicitly opted-in routes may produce simulator work.
ALTER TABLE crm_export_routes ADD COLUMN simulator_work_stage text
 CHECK (simulator_work_stage IS NULL OR simulator_work_stage='C7:PREPARATION');

CREATE TABLE crm_simulated_deliveries (
 export_id bigint PRIMARY KEY REFERENCES crm_order_exports(id),
 phase text NOT NULL DEFAULT 'search' CHECK(phase IN ('search','creating','linked','writing','moving')),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','retry','review','done')),
 deal_id bigint CHECK(deal_id>0),
 attempts int NOT NULL DEFAULT 0,
 next_at timestamptz NOT NULL DEFAULT now(),
 lease_until timestamptz,
 reason text NOT NULL DEFAULT 'queued',
 CHECK((state='running')=(lease_until IS NOT NULL)),
 CHECK(phase IN ('search','creating') OR deal_id IS NOT NULL)
);
CREATE FUNCTION enqueue_simulated_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO crm_simulated_deliveries(export_id)
 SELECT NEW.id FROM crm_export_routes WHERE id=NEW.route_id AND stopped_at IS NULL
 AND simulator_work_stage IS NOT NULL ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER simulated_delivery AFTER UPDATE OF state ON crm_order_exports
 FOR EACH ROW WHEN (NEW.state='preview' AND OLD.state='running')
 EXECUTE FUNCTION enqueue_simulated_delivery();
