-- Independent of orders, payments, export routes and the simulator queue.
-- A database has exactly one possible trial destination and two possible slots.
-- No rows are provisioned by migration or by application startup.
CREATE TABLE crm_bitrix24_trial_target (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 brand_id bigint NOT NULL,
 connection_id bigint NOT NULL,
 account_id uuid NOT NULL,
 provider text NOT NULL DEFAULT 'bitrix24' CHECK (provider='bitrix24'),
 target_hash text NOT NULL CHECK (target_hash ~ '^[0-9a-f]{64}$'),
 FOREIGN KEY (brand_id,connection_id,provider,account_id)
 REFERENCES crm_connections(brand_id,id,provider,external_account_id),
 UNIQUE (singleton,brand_id,connection_id,account_id,target_hash)
);

CREATE TABLE crm_bitrix24_trial_slots (
 slot smallint PRIMARY KEY CHECK (slot IN (1,2)),
 singleton boolean NOT NULL DEFAULT true CHECK (singleton),
 brand_id bigint NOT NULL,
 connection_id bigint NOT NULL,
 account_id uuid NOT NULL,
 target_hash text NOT NULL,
 FOREIGN KEY (singleton,brand_id,connection_id,account_id,target_hash)
 REFERENCES crm_bitrix24_trial_target(singleton,brand_id,connection_id,account_id,target_hash),
 phase text NOT NULL DEFAULT 'search' CHECK (phase IN ('search','creating','linked','writing','moving')),
 state text NOT NULL CHECK (state IN ('running','retry','review','done')),
 deal_id bigint UNIQUE CHECK (deal_id>0),
 attempts int NOT NULL CHECK (attempts BETWEEN 1 AND 5),
 lease_until timestamptz,
 next_at timestamptz NOT NULL DEFAULT now(),
 reason text NOT NULL DEFAULT 'started',
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((state='running')=(lease_until IS NOT NULL)),
 CHECK ((phase IN ('search','creating'))=(deal_id IS NULL)),
 CHECK (state<>'done' OR (phase='moving' AND reason='verified'))
);
