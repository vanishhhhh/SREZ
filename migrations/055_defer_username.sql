-- Pending registrations must not reserve a public name before email proof.
-- Keep existing users (including previous pending registrations) unchanged.
ALTER TABLE users
    ADD COLUMN pending_username text,
    ALTER COLUMN username DROP NOT NULL,
    ADD CONSTRAINT users_pending_username_check CHECK (
        (username IS NOT NULL AND pending_username IS NULL)
        OR (username IS NULL AND pending_username IS NOT NULL
            AND pending_username COLLATE "C" ~ '^[a-z0-9_]{3,30}$'
            AND email_verification_required AND email_verified_at IS NULL)
    );
