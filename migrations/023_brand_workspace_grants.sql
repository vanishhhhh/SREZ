-- Provisional number, pending confirmation of the payment migration sequence.
-- Legacy binaries must fail closed for employees during a mixed-version restart.
ALTER TABLE brand_memberships DROP CONSTRAINT brand_memberships_role_check;
ALTER TABLE brand_memberships DROP CONSTRAINT brand_memberships_check6;
UPDATE brand_memberships SET role = 'staff' WHERE role = 'editor';
ALTER TABLE brand_memberships ADD CHECK (role IN ('owner', 'staff'));
ALTER TABLE brand_memberships ADD CHECK (
    role <> 'staff' OR
    (status IN ('invited', 'declined') AND invited_at IS NOT NULL AND joined_at IS NULL) OR
    (status = 'active' AND joined_at IS NOT NULL) OR
    (status = 'revoked' AND (invited_at IS NOT NULL OR joined_at IS NOT NULL))
);
ALTER TABLE brand_memberships ADD UNIQUE (user_id, brand_id, role);

CREATE TABLE brand_membership_grants (
    user_id BIGINT NOT NULL,
    brand_id BIGINT NOT NULL,
    membership_role TEXT NOT NULL DEFAULT 'staff' CHECK (membership_role = 'staff'),
    grant_name TEXT NOT NULL CHECK (grant_name IN ('editor', 'support')),
    PRIMARY KEY (user_id, brand_id, grant_name),
    FOREIGN KEY (user_id, brand_id, membership_role)
        REFERENCES brand_memberships (user_id, brand_id, role)
);

INSERT INTO brand_membership_grants (user_id, brand_id, grant_name)
SELECT user_id, brand_id, 'editor' FROM brand_memberships
WHERE role = 'staff' AND status IN ('active', 'invited');

CREATE TABLE brand_membership_grant_audit (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand_id BIGINT NOT NULL,
    target_user_id BIGINT NOT NULL,
    actor_user_id BIGINT NOT NULL REFERENCES users(id),
    previous_grants TEXT[] NOT NULL,
    new_grants TEXT[] NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (target_user_id, brand_id) REFERENCES brand_memberships(user_id, brand_id),
    CHECK (actor_user_id <> target_user_id),
    CHECK (previous_grants <@ ARRAY['editor', 'support'] AND new_grants <@ ARRAY['editor', 'support']),
    CHECK (previous_grants <> new_grants)
);
