ALTER TABLE users ADD COLUMN agreement_version TEXT, ADD COLUMN agreement_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD CONSTRAINT users_agreement_acceptance_complete CHECK ((agreement_version IS NULL AND agreement_accepted_at IS NULL) OR (agreement_version IS NOT NULL AND length(btrim(agreement_version)) > 0 AND agreement_accepted_at IS NOT NULL));
