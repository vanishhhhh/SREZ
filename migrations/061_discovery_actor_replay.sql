-- Existing global uniqueness implies both narrower constraints already hold.
-- Keep server-generated UUIDs unique across all accounts.
ALTER TABLE discovery_events DROP CONSTRAINT discovery_events_pkey;
CREATE UNIQUE INDEX discovery_server_id ON discovery_events(event_id) WHERE trust='server';
CREATE UNIQUE INDEX discovery_client_id ON discovery_events(user_id,guest_id,event_id)
 NULLS NOT DISTINCT WHERE trust='client';
