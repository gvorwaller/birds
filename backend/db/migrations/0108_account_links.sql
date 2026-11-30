-- td-4acf1a: accounts for outside birders.
-- Plan: docs/2026-11-29-accounts-for-outside-birders-plan-CC.md (Slice 2).
--
--   signup_links   group links ("Duval Audubon"): one link, a number of
--                  seats, an expiry; anyone holding it makes their own account
--   account_links  personal links: an invite (set your first password) or a
--                  reset (set a new one), one open link per account
--   users.email / account_origin / joined_via
--
-- Only the sha256 of a link's token is stored; the token itself is shown to
-- the admin once. birds_app may create links and mark them used or revoked,
-- but can never change a hash or an expiry, or delete a link: 0002's default
-- privileges are revoked first, then only what's needed is granted back. A
-- link goes away only with its account (FK cascade, run as the table owner).

CREATE TABLE signup_links (
    id          BIGSERIAL PRIMARY KEY,
    token_hash  TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    label       TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
    max_uses    INT  NOT NULL CHECK (max_uses BETWEEN 1 AND 200),
    used_count  INT  NOT NULL DEFAULT 0,
    expires_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ,
    -- Deleting the issuer leaves the link (and who joined through it) in place.
    created_by  INT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (used_count BETWEEN 0 AND max_uses),
    CHECK (expires_at > created_at)
);

ALTER TABLE users
    ADD COLUMN email TEXT
        CHECK (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
    -- How the account came to be; NULL for every account made before this.
    ADD COLUMN account_origin TEXT CHECK (account_origin IN ('admin', 'invite', 'group')),
    ADD COLUMN joined_via BIGINT REFERENCES signup_links(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE account_links (
    id          BIGSERIAL PRIMARY KEY,
    user_id     INT  NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose     TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
    token_hash  TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ,
    revoked_at  TIMESTAMPTZ,
    created_by  INT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (expires_at > created_at),
    CHECK (used_at IS NULL OR revoked_at IS NULL)
);

-- One open (unused, unrevoked) link per account. An expired open link is
-- revoked when a new one is issued, so it never blocks this.
CREATE UNIQUE INDEX account_links_one_open ON account_links (user_id)
    WHERE used_at IS NULL AND revoked_at IS NULL;

REVOKE ALL ON signup_links, account_links FROM birds_app;
GRANT SELECT, INSERT ON signup_links, account_links TO birds_app;
GRANT UPDATE (used_count, revoked_at) ON signup_links TO birds_app;
GRANT UPDATE (used_at, revoked_at) ON account_links TO birds_app;
REVOKE ALL ON SEQUENCE signup_links_id_seq, account_links_id_seq FROM birds_app;
GRANT USAGE, SELECT ON SEQUENCE signup_links_id_seq, account_links_id_seq TO birds_app;
