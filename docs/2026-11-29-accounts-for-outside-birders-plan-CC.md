# Birds accounts for outside birders: group link, personal links, password management (td-4acf1a)

*Plan by CC1, 2026-11-29. Reviews: CODEX1 rounds 1–3, AGY4 and GROK2 (all folded in; see the log at the end). The "UI/UX requirements (GROK2)" section governs where it is more specific than the sections above.*

## Context

The Duval Audubon chapter president is interested in Birds, so people outside the family may start using it. Today:
- Accounts exist only when Gaylon creates them in Settings → User admin (`src/routes/settings/+page.server.ts:722` `create_user`).
- Nobody can change their own password.
- An admin password reset (`set_user_password`, `:842`) leaves the user's other sessions signed in.
- The app sends no email.
- The login page says only "Sign in to continue."
- There's no first-run guide. Help has one thin line about the API key, and `help/+page.svelte:615` is wrong about where the life list comes from.

The 2026-10-09 assessment (td-e7e829) lists gates to clear before outside users. The restore drill is done (td-cf46cf). Still open:
- the Cloudflare→origin leg is unencrypted (Flexible TLS)
- login has no rate limit
- there is no privacy note

**Owner decisions (2026-11-28):**
1. **Accounts:** a group link plus personal links.
   - **Group link:** one link per group (e.g. "Duval Audubon"), with an expiry and a cap on sign-ups, cancellable by Gaylon. People choose their own username and password, and the link's issuer gets a push when someone joins. This covers td-733074.
   - **Personal link:** Gaylon adds the person, and the app makes a one-time setup link (the madonnahist pattern).
2. **Email:** no email service. "Email invite" opens a filled-in message in Gaylon's own Mail app, and Copy also works. The same guidance is on an in-app Welcome page. A forgotten password is handled by Gaylon making a reset link.
3. **Safety gates are in this plan:** origin TLS for birds only, a login rate limit, and a public Privacy page.

**Reference implementation:** madonnahist fe0cf4f / b0a2dee (`/Users/gaylonvorwaller/madonnahist`). What comes across from it:
- **Token handling:** sha256-hashed 32-byte base64url tokens, and every lifecycle step serialized on the user row lock (`invites.ts:122–149, 183–204`).
- **Change password:** conditioned on the verified hash, and it rotates the current session (`app/account/+page.server.ts:105–116`).
- **Request handling:** `no-store` / `noindex`.
- **Grants:** the REVOKE-then-column-grant pattern from 0028.

What changes for birds:
- The rate limiter is redesigned (below).
- The token travels in the URL **fragment** (`/join#t=…`), not the path, so no server-side log ever sees it (CODEX1 #1, round 2).
- madonnahist has no email, group link or reset links. Those are new here.

## Slice 1: safety gates (ship first; Privacy is the only visible change)

**1a. Origin TLS for birds only (CODEX1 #8).** Read-only first:
- `nginx -T` on the droplet, to see every server block on 80 and 443, the `default_server`s, and IPv4 and IPv6.
- A baseline for each sibling site: status, redirect, a content hash, and default-host behavior.

Then, each step with Gaylon's go:
1. **Stage the certificate.** A Cloudflare Origin CA certificate for `birds.gaylon.photos`, made in Gaylon's signed-in Cloudflare dashboard (driven through Chrome, with his consent click). It's installed at `/etc/ssl/cloudflare/birds.gaylon.photos.{pem,key}`, with the key mode 600 and owned by root, before any config references it.
2. **nginx:** a separate `server { listen 443 ssl; listen [::]:443 ssl; server_name birds.gaylon.photos; … }` block.
   - It proxies the same way as the :80 block.
   - It sets `proxy_set_header X-Forwarded-Proto https`.
   - The existing :80 birds block stays unchanged for now.
   - nginx picks a default per address and port, including implicit ones. So for each **new** socket (443 on IPv4, and on IPv6), a `listen … default_server` block with `ssl_reject_handshake on` is added, unless `nginx -T` shows a default there already. Birds then never becomes the TLS default for another hostname.
   - Existing sockets and their defaults are untouched. Where TLS already existed, unknown-SNI behavior must match its baseline (CODEX1 #8, round 2).
3. **Deploy safety.** `scripts/deploy-to-DO.sh:125–132` installs the conf before `nginx -t`, and skips both the test and the reload on a later checksum match. The fix:
   - Snapshot the previous birds conf.
   - Install, run plain `nginx -t` (cs.md 2026-11-11 incident), and reload.
   - On a failed test or reload, restore the snapshot and run `nginx -t` again. The checksum is recorded only after a successful reload.
4. **Verify the origin** before touching Cloudflare:
   - `curl --cacert <Cloudflare Origin CA root> --resolve birds.gaylon.photos:443:<origin> https://birds.gaylon.photos/api/health`, on IPv4 and IPv6. It checks SNI, that the certificate chains to the Origin CA root with the right hostname, and that health returns 200.
   - Every sibling matches its baseline on IPv4 and IPv6.
   - On the **new** 443 sockets only, an unknown or missing SNI is refused. Existing sockets match their recorded baselines (CODEX1 #8, round 3).
5. **Cloudflare Configuration Rule:** hostname equals `birds.gaylon.photos` → SSL **Full (strict)**. The zone stays Flexible, so gifts, madonnahist and gaylon.photos don't move.
   - Then verify, with the cache bypassed: health, a login on Gaylon's phone, and the origin access log showing birds arriving on 443.
6. **Rollback, in reverse order:** delete the Cloudflare rule, remove the 443 block (redeploy), remove the certificate.
7. **Leave plaintext for now.** Closing birds' :80 proxy is a follow-up td, after a week on strict.
8. **Docs:** update the memory `droplet-https-cloudflare` and the nginx header comment.

**1b. Login rate limit (CODEX1 #9).** New `src/lib/server/rate-limit.ts`, built around reserving capacity before any expensive work:
- **Order of admission** (CODEX1 #9, round 3):
  1. A cheap global admission bound that can't be evicted, checked before any key built from user input is allocated.
  2. Wait (bounded, see Busy limit) for one of the argon2 slots.
  3. Only then reserve the failure budget: the per-username bucket (trimmed, lowercased, truncated to 64 characters), or the per-link bucket for join and invite.
  4. Hash.
  5. Refund the reservation in the same window on success.
- So 25 valid joins arriving together queue for the slots instead of filling the per-link failure budget before any of them succeeds.
- **Only real failures count.** A successful login releases its reservation in the same window. So does any attempt refused before a password was checked, whether by the busy limit or by a later bucket: every reservation taken for that attempt is released (CODEX1 #9, round 2).
- **Busy limit.** A separate in-flight cap of 4 concurrent argon2 operations is shared by login, join, redeem and change-password. A request waits up to 10 s for a slot before it reserves any failure budget. Only after that wait does it get 503 "Busy, try again in a moment.", with nothing charged.
- **Limits:**
  - login: 10 failures per username per 15 minutes, 300 failures overall per 10 minutes
  - 429 with `Retry-After`
  - per-key maps capped at 5,000, and when full, a new key falls back to the global bucket instead of evicting one that's still in use
- **No IP keys.** Nothing is keyed by IP or by a forwarded header (`deploy/nginx.conf:47–50`).
- **A process restart clears the buckets.** That's accepted, and documented in the module.
- The timing-equalizing dummy hash stays.

**1c. Login can't mint a session against a stale password (CODEX1 #2).**
- `createSession(userId, client?)` in `src/lib/server/session.ts:13–21` accepts a transaction client.
- Login reads the hash and verifies it outside any transaction. Then, in one transaction, it:
  1. locks the user row
  2. rechecks that `password_hash` still equals the hash it verified
  3. updates `last_login_at`
  4. inserts the session
- The cookie is set only after commit. If the hash changed in between, the answer is the generic "Wrong username or password."
- Every account-creation and password path uses this pattern.

**1d. Admin-only shared actions (CODEX1 #6).**
- Audit every form action and `+server.ts` write endpoint for actions that change shared data.
- `settings` `flush_cache` (`:692`) and `sync_gallery` (`:702`) have no role check today. Gate them, and hide their controls, for non-admins.
- The audit's list of actions goes into the td.
- Any other shared-data writer an ordinary user can reach is either gated or documented as intentional. Example: first-time species enrichment (td-0753d0) is intentional.

**1e. Privacy page (CODEX1 #13).** Public `/privacy`, an exact entry in `PUBLIC_PATHS` (`src/hooks.server.ts:51`). Short, plain text covering:
- **What's stored:**
  - account details
  - optional email
  - eBird API key, and the optional eBird sign-in (encrypted, and used only for life-list sync; a CSV upload works instead)
  - life list
  - home area
  - trips
  - alert settings and notification devices
  - species-view history, if turned on
  - performance diagnostics: page timings and stall reports. Trip field-sheet tokens are removed from the timing log in Slice 1 (1f) (CODEX1 #13, round 3).
- **Who sees what:**
  - Personal: your key, sign-in and home.
  - Trips: you, any family-viewer account linked to you, and anyone you give a trip's field-sheet link to (`share/trip/[token]`) (CODEX1 #13, round 2).
  - Seen by every signed-in member: a life list whose owner turns on sharing (dates, places, map pins, checklist links). Also recent background tasks, such as life-list syncs or hotspot refreshes, which appear in the shared Jobs list with your display name but none of your private data (AGY4 #8).
- **Cookies:** one sign-in cookie. No ads and no third-party tracking.
- **Who runs it:** Gaylon, as a personal, non-commercial project.
- **Other notes:**
  - links to the eBird and Google Maps terms, as Google requires
  - sync via the eBird sign-in can break, and the CSV import always works
- **Deleting your account:** in Slice 1, "ask Gaylon, the person who invited you". No email address or phone number appears on this public page (AGY4 #8). Slice 2 adds Settings → Account → Delete my account for ordinary accounts; admin and family-viewer accounts still ask Gaylon.
- **Links to it:** the login page footer, the invite and join pages, and Settings.

**1f. Trip field-sheet tokens out of the timing log (CODEX1 #13, round 3).** `share/trip/[token]` carries its credential in the path (`share/trip/[token]/+server.ts:12–17`). That path reaches `perfLogLine` (`hooks.server.ts:167, 219–222` → `request-timing.ts:106`). Server-side `redactPath()` replaces the token segment with `redacted` before it's logged; the same function, inside `pathOrNull`, cleans stall-report paths in the browser and on the server. A unit test covers it, and a request test confirms that a marker token is absent from the log line.

**1g. Sharing audience (CODEX1 #13).**
- Settings' life-list sharing text (`settings/+page.svelte:206–211`) becomes "every Birds member, including birders you don't know".
- Before the first outside invitation, the existing family sharers are told this. Gaylon decides whether to turn sharing off, and the app doesn't change any flag itself.

## Slice 2: accounts and passwords

**Migration `0108_account_links.sql`** (CODEX1 #11). 0108 is free at 4c377c7, since the runner tracks full filenames; recheck at merge.

New table `signup_links`, created first:
- `id BIGSERIAL`
- `token_hash TEXT NOT NULL UNIQUE CHECK (~ '^[0-9a-f]{64}$')`
- `label TEXT NOT NULL` (1–60 characters)
- `max_uses INT NOT NULL CHECK (1..200)`
- `used_count INT NOT NULL DEFAULT 0`, with `CHECK (used_count BETWEEN 0 AND max_uses)`
- `expires_at TIMESTAMPTZ NOT NULL`, `revoked_at`
- `created_by INT NULL REFERENCES users(id) ON DELETE SET NULL` (deleting the issuer leaves the group link in place)
- `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, with `CHECK (expires_at > created_at)`

Changes to `users`:
- `users.email TEXT NULL`:
  - a basic format CHECK of at most 254 characters
  - a unique index on `lower(email)` where not null
  - marked unverified everywhere it's shown (CODEX1 #7)
- `users.account_origin TEXT NULL CHECK IN ('admin','invite','group')`. NULL means a historical account, shown with no provenance (CODEX1 #13).
- `users.joined_via BIGINT NULL REFERENCES signup_links(id) ON DELETE SET NULL`

New table `account_links`, for personal links:
- `id BIGSERIAL`
- `user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `purpose TEXT NOT NULL CHECK IN ('invite','reset')`
- `token_hash TEXT NOT NULL UNIQUE` (64 hex)
- `expires_at TIMESTAMPTZ NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `used_at`, `revoked_at`
- `created_by INT NULL … ON DELETE SET NULL`
- `CHECK (expires_at > created_at)` and `CHECK (used_at IS NULL OR revoked_at IS NULL)`
- a partial unique index, one open link per user, `WHERE used_at IS NULL AND revoked_at IS NULL`
  - an expired open link is revoked when a new one is issued
- link lifetimes: invite 30 days, reset 3 days

Grants on both new tables, run as birds_owner:
- First REVOKE the 0002 default DML. Then grant `birds_app` SELECT and INSERT, and UPDATE only on `(used_at, revoked_at)` / `(used_count, revoked_at)`. No DELETE.
- Grant USAGE on the sequences back.
- Rows go away only through the user-delete cascade, which runs as the FK action.

**Server: `src/lib/server/account-links.ts` (new).**

*Token helpers:* `newToken()`, `hashToken()`, `TOKEN_RE = /^[A-Za-z0-9_-]{43}$/`. Links are built from `BIRDS_PUBLIC_ORIGIN`, never from the Host header.

*Personal links* (CODEX1 #4). Every step locks the target user row first, then the link rows:
- **Invite someone:** in one transaction, insert a user (role `user`, set explicitly; `account_origin = 'invite'`; a password hash of a discarded random secret) and its invite link.
- **New link / Reset link:** lock, revoke the open link, insert.
- **Cancel link:** lock, revoke only (CODEX1 #4, round 2).
  - An invite link is allowed only for an account that has never signed in.
  - A reset link is allowed for any user or admin, including a never-signed-in account, which gets an invite instead.
  - **Issuing a reset link signs no one out and leaves the old password working** (CODEX1 #3). It's a recovery path for someone who has forgotten their password, not a lockout. Locking someone out is done by deleting the account.
- **Redeem**, in one transaction:
  1. find the link by hash, then lock the user row, then lock the link row
  2. check open, not revoked, and `expires_at > clock_timestamp()`, read after the locks (CODEX1 #10)
  3. purpose and target come from the stored row only
  4. a conditional consume must touch exactly one row
  5. set `password_hash` and `last_login_at`, delete all the user's sessions, insert a new session on the same client
- **Admin `set_user_password`:** under the same lock, also revokes open links and deletes the user's sessions.

*Group join* (CODEX1 #10). In one transaction:
1. Lock the `signup_links` row FOR UPDATE.
2. Check not revoked, `expires_at > clock_timestamp()` and `used_count < max_uses`, then increment.
3. Insert the user with role `user`, `account_origin = 'group'`, `joined_via` and `last_login_at = now()`. The role is never read from the form. Recording the first sign-in is what makes the admin's row offer a Reset link, not an invite (CODEX1 #4, round 2).
4. Insert the session on the same client.

A unique violation on username or email is thrown out of `withTransaction` (`src/lib/db.ts:125–135`) so the whole transaction, seat included, rolls back. It is then mapped to "That username is taken" or "That email is already used". The cookie and the push only happen after commit.

*Join notification* (CODEX1 #14):
- After commit, a best-effort push to the link's issuer (`signup_links.created_by`), else the lowest-id admin.
- The issuer's devices are re-read just before sending, as `external-sources/refresh.ts:519–530` does.
- A failure is logged and never changes the join's outcome.
- Text: "{display name} joined Birds via {label}". Tapping it opens Settings → User admin.

**Public routes: `/invite` (set your password) and `/join` (create your account)** (CODEX1 #1, round 2).
- **The token is in the fragment.** Links look like `https://birds.gaylon.photos/join#t=<token>`.
  - Browsers never send a fragment to the server. So the token can't reach nginx's access or error log, the Referer header, the request-timing log, `handleError`, or any proxy.
  - **Before SvelteKit starts** (CODEX1 #3, round 3), a small inline script in `src/app.html` runs first, only on `/join` and `/invite`. It takes `#t=…` into a window variable and calls `history.replaceState(history.state, '', pathname + search)`. Kit then hydrates from, and records in `history.state`, a URL with no token. The page takes the token from that variable and deletes the variable. The token is never written to any storage.
  - **After a refresh, or if iOS evicts the tab**, the token is gone. The page says "This page lost its link, for example after a refresh. Go back to the original message and tap the link again." That wording is separate from the expired-link screen (AGY4 #11).
  - **On a bfcache restore** (`pageshow` with `persisted`), the page re-runs the check, covering both session and link state, before enabling submit.
  - **Every request is an enhanced same-origin fetch** (`use:enhance`) (CODEX1 #2, round 3): the `?/check` that returns the link's state (plus the username for `/invite`), the in-place `?/signout`, and the final submit. Kit's origin check still applies. On a retryable error (a username taken, a password typo, busy), the live component and its in-memory token stay, so the person corrects the form and resubmits with the original link.
- **No JavaScript:** these two pages need it, and `<noscript>` says so. Every other page still works without it.
- **Client-side safety net:** `redactPath()` in `src/lib/redact-path.ts` removes any `#t=` or token-shaped segment before nav-watch writes to browser storage (`src/lib/nav-watch.ts:200, 234–235, 499`) or a stall report is sent (`client-stalls.ts:46–52`). Today those only record `pathname`, which never carries the fragment anyway.
- **`/invite`:** the username is shown read-only. Fields use `autocomplete=username` / `new-password`.
- **`/join`:** fields are display name, username (`^[a-z0-9_]{3,32}$`), password ×2 (8–200 characters), and optional email (AGY4 #4).
  - Username has `autocapitalize="none" autocorrect="off" spellcheck="false"` and the help text "3–32 characters: lowercase letters, numbers or underscores (no spaces or @)". What's typed is trimmed and lowercased before checking.
  - Under Email: "Optional, only so Gaylon can recognize your account if you need help. Birds never sends email."
- **Rate limits** (CODEX1 #9):
  - `?/check`: 300 per 10 minutes, global.
  - Failed submits: 10 per link and 100 global per 10 minutes. Successful joins aren't counted against the link, so a 25-person chapter evening works.
  - Successful joins per link are bounded by its seats.
  - Both share the argon2 busy limit.
- **Problem screens:** expired, used, cancelled, full and invalid each say "Ask Gaylon for a new link."
- **Signed-in browser** (CODEX1 #12; round 3 #4):
  - The session cookie is SameSite=Strict, so a click from webmail can render signed-out HTML while the same-origin check POST still carries the session. So both `?/check` and the final action enforce the live-session gate on the server. If any session is present (viewers included), they return the signed-in state ("You're signed in as {name}. Sign out to use this link.") and change nothing.
  - The hook's viewer write-block (`hooks.server.ts:111–126`) gets an allowlist entry for exactly these three actions, so a viewer sees that screen instead of a bare 403.
  - **Sign out** is the page's own `?/signout` action. It deletes the session, clears the cookie, and answers in place, with no 303. Then a fresh check confirms the signed-out state. The token stays in memory, including when sign-out fails.
- **Headers:** both pages send `no-store` and a `noindex` meta tag. There's no `no-referrer` (CODEX1 #2, round 3): the token isn't in the path, and browsers never put a fragment in the Referer, so the default policy is safe. It also avoids native POSTs sending `Origin: null`. After success the page goes to `/welcome`.
- **What this does and doesn't cover:** the token is kept out of Birds' own request lines and logs. An email service that inspects or rewrites links (e.g. Microsoft Safe Links) is outside that guarantee. That's acceptable for one-time links that expire, and the Privacy page doesn't claim otherwise.
- **No nginx log changes:** no request line ever carries a token.

**Admin: Settings → User admin (`settings/+page.svelte:726`).** Every action is checked server-side as admin. Role, owner and target are never trusted from the form.
- **Order on the tab** (AGY4 #1, #12):
  1. **Group links**
  2. **Invite someone**
  3. **Users**
  4. **Add family viewer or admin (manual password)…**: the existing `+ Add a user` form, collapsed and renamed
  5. **Usage by user**, collapsed, with its species and trip counts also shown on each Users row
- **Invite someone:** name, username, optional email. It opens the link dialog.
- **Group links:**
  - **Create:** label, how many people (default 25), days open (default 30). It opens the link dialog with group wording.
  - **Open links:** "Duval Audubon: 7 of 25 joined, open until Dec 28", with **Cancel link**. Cancel asks to confirm first ("Cancel the Duval Audubon link? Nobody else can join with it.").
  - **Past group links (N):** expired, full and cancelled links, collapsed (AGY4 #3).
- **Users rows** show the buttons for that row's state only (AGY4 #2):

| Row state | Buttons |
|---|---|
| never signed in, invite link open | **Replace invite link**, **Cancel link** |
| never signed in, no open link | **New invite link** |
| has signed in (user or admin), no open reset | **Reset password link** |
| has signed in, reset link open | **Replace reset link**, **Cancel link** |
| viewer | none; **Set password manually…** sits in a per-row fold |

  - A row also shows the email, marked "(unverified)" if the user entered it; provenance only where recorded ("joined via Duval Audubon", "invited"); and last sign-in.
  - **Set password manually…** is in a per-row fold for every role (AGY4 #1).
- **The link dialog** (AGY4 #3, #10):
  - It shows the link, **Email invite** (a `mailto:` built from separately encoded fields), **Copy message** and **Copy link**.
  - Copy shows a brief "Copied" message.
  - It closes only with an explicit **Done** button. Backdrop taps and Escape don't close it, so a stray tap on the iPhone can't lose a link that's shown only once.
  - Personal links: "Shown only now. If it's lost, use Replace … link."
  - Group links: "Shown only once. Copy or email it now. If it's lost, cancel this link and create a new one."
- **Who the email goes to** (CODEX1 #7, round 2):
  - The Invite dialog fills To: with the address Gaylon just typed.
  - The Reset dialog leaves To: **empty**. It shows the stored address for reference, with "Send this only to an email or phone number you already know is theirs. Anyone with the link can set the password." So a reset always goes through a contact Gaylon knows independently.
- **mailto length:** the whole **encoded** `mailto:` URI is capped at 2,000 characters. The raw templates are about 1,100 characters, so normal names fit without trimming (AGY4 #7). Only an unusually long name or label makes the builder shorten the Things to try list.
- **Who sees what:** the user list, emails and links are returned only to admins (`settings/+page.server.ts:49–79` today). Ordinary users get none of it.

**Account: Settings, new "Account" section for users and admins.**
- **Change password:**
  - current password, new ×2
  - typos are checked before the rate limit (5 per 15 minutes)
  - verify, then in one transaction: lock the user, recheck the presenting session still exists, update conditioned on the verified hash (409 on a concurrent reset), delete all sessions, insert a rotated session for this browser (CODEX1 #3), revoke open links
  - the cookie is set after commit
- **Email:** edit, with an "(unverified)" note.
- **Delete my account** (CODEX1 #5):
  - offered to the **user** role only. Admins are deleted by another admin.
  - a separate entry point that takes its target from the live session only, typed-username confirmation
  - shares `deleteAccount`'s transactional body (`account-delete.ts:58–108`) through an internal function, keeping its checks: dependent viewers, running and recurring jobs, cancelling pending jobs, and nulling the requester on finished ones
  - the existing admin-target `delete_user` keeps refusing a self-target. It also gets a remaining-admin rule under a shared lock (CODEX1 #5, round 2):
    - when the target is an admin, the transaction first locks every admin row `ORDER BY id FOR UPDATE`
    - it then rechecks that the actor still exists and is an admin, and that at least one other admin remains
    - so two admins deleting each other at the same moment run one after the other, and the second finds its actor gone
  - after deletion the user is signed out to `/login`
- All three use the account-bound `accountId` check (`settings/+page.server.ts:288–298`).

**Messages** (pure builders in `src/lib/account-messages.ts`, unit-tested):
- Every field is encoded separately. The encoded `mailto:` URI is at most 2,000 characters, so it opens in Mail on Mac and iPhone.
- **Personal invite** (AGY4 #7):
  1. "I've set up a Birds account for you. Birds is a free birding planner I built around your eBird life list."
  2. **Tap this link to set your password.** It works once and expires {date}. Your username is {username}.
  3. **Then follow the Get started checklist in the app.** It walks you through a free eBird API key, your life list and your home area, in about five minutes. Help → Getting started has the same steps.
  4. **Things to try:**
     - Home: what's being reported near you now, with the birds you still need picked out
     - Field guide: every species in the world, with similar species compared side by side
     - Recent sightings for any hotspot
     - Forecast: where and when a species turns up, by month
     - Trips: a few stops planned around the birds you need
  5. Signed "Gaylon".
- **Group link:** written so the chapter president can forward it as is.
  - A short greeting to the president at the top, easy to delete.
  - Then a self-contained body: "Birds is a free, personal birding planner that Gaylon Vorwaller built around your eBird life list." Then "Tap this link to make your own account (choose your own username and password). It's open until {date} for the first {N} people." Then the same Get started and Things to try.
  - The text makes no claim about Gaylon's own relationship to the group. He can add one in Mail before sending.
- **Reset** (AGY4 #9): "Here's a link to set a new password for your Birds account ({username}). It works once and expires {date}." Then the link, and "If you didn't ask for this, you can ignore it."
- Raw templates stay around 1,100 characters.
- The final wording goes to Gaylon before code.

**Welcome / Get started (`/welcome`)** (CODEX1 #12):
- **Access:** server-guarded. Users and admins only; viewers are redirected Home; signed-out visitors go to login.
- **The page:** a checklist with live status, in four steps:
  1. **eBird API key** (AGY4 #5). It's described in plain words: "lets Birds show recent eBird sightings and rarities near you". Three steps:
     1. Open ebird.org/api/keygen (new tab) and sign in with your eBird account.
     2. eBird asks for a project title and description. Type anything short, such as "Personal birding planner". It's free and approved at once.
     3. Copy the key and paste it below.
  2. **Your life list** (AGY4 #6). Two ways:
     - **(a) eBird sign-in.** Saving the sign-in **starts the sync immediately**, as one action. Live status shows "Syncing your life list… you can carry on to step 3", and then the species count. It notes that the sign-in is encrypted, and that this kind of sync can break when eBird changes its site.
     - **(b) Upload a CSV.** This leads with the quick one: in My eBird → Life List, use **Download (CSV)**, then upload that file. A note warns that "Download my data" instead emails a `.zip`, which must be unzipped to `MyEBirdData.csv` first. The importer reads both (`parseLifeListCsv`, `ebird-account.ts:579`).
  3. **Home area.**
  4. **Things to try:** links to Home, Field guide, an example species with similar species, Forecast and Trips.
- **The forms** post to the existing Settings actions: `save_api_key :338`, `save_login :354`, `sync_lifelist :472`, `import_csv :670`, `save_home :419`.
  - Each first gets the `accountId` check (`:288–298`). A form left open across an account switch gets 409 "Your account changed", never a save to the wrong user.
  - No-JS validation errors return to `/welcome#step-N`.
- **Afterwards:**
  - Finished steps collapse.
  - A **Skip for now: go to Home** link is always there.
  - Home's "Get set up" card (`src/routes/+page.svelte:872`) checks the key **and** the life list. It links here until both are set, and notes "Until your life list is in, every bird shows as one you need." (AGY4 #6)
  - The Settings eBird cards get `id` anchors.
- **No-JS:** kept to plain form posts that return to the right step. Nothing beyond that (AGY4 #12).

**Help (`src/routes/help/+page.svelte`):**
- A new first section, **Getting started**, matching Welcome.
- `/help#getting-started` opens it (the accordion state is component-only today, `:4–7`).
- Fix `:615`: the life list comes from the eBird sign-in or CSV, not the key.
- Fix `:845`: the account-creation wording.
- A Version History entry.

**Login page:** a line under the title, "A birding planner built around your eBird life list." Below the form: "Need an account or forgot your password? Ask Gaylon for a link. · Privacy" (AGY4 #11).

## UI/UX requirements (GROK2)

**The link pages (`/join`, `/invite`)**
1. **No app chrome on `/join` and `/invite`, even when signed in.** No top bar and no bottom nav, the same as `/login` when signed out. The token exists only in memory, so leaving the page loses it:
   - Privacy and every other link on these pages open in a new tab.
   - The signed-in screen says to stay on the page, because leaving loses the link.
   - After the in-place `?/signout`, `invalidateAll()` runs before the form is shown.
2. **Each result gets its own screen:**
   - **The check fails** (offline, busy, 429): the token is kept, and the page says "Couldn't check this link. Try again." with a Try again button. It never shows the lost-link sentence.
   - **A used personal link:** leads with **Sign in**, then "If that wasn't you, ask Gaylon for a new link."
   - **Expired, cancelled, full and invalid:** each keeps "Ask Gaylon for a new link".
     - Where the server knows it, the message is specific: "The Duval Audubon link is full (25 people have joined)." or "This link expired on Dec 28." Invalid stays generic.
   - **Busy and 429 on submit:** the person stays on the filled-in form, with a `role="alert"` message.
3. **No JavaScript:** the page shows only "This page needs JavaScript to keep your link private. Turn it on, then open the link again from the original message." The form isn't rendered until the script has run.
4. **`/invite` has two password fields,** like `/join`:
   - Both use `autocomplete="new-password"`, with "At least 8 characters." under them.
   - A mismatch shows "Those passwords don't match." with `role="alert"`.
   - The username is a **readonly input** (not disabled) with `autocomplete="username"`, so iOS saves the pair.

**Fields and dialogs**

5. **Field attributes:**
   - Email (on `/join` and Account): `type="email" inputmode="email" autocomplete="email"`. An empty email saves as cleared. "Birds never sends email" and "(unverified)" appear next to it.
   - Change password: `autocomplete="current-password"`, then two `new-password` fields. On success: "You're still signed in on this browser. Other browsers will need the new password."
   - Group size and days: `type="text" inputmode="numeric" pattern="[0-9]*"`, like the field-guide radius.
   - Username is lowercased in the field as it's typed.
   - Inputs stay at `font-size: 1rem` (18px html), above the iOS 16px floor.
6. **The link dialog** is built new. It does **not** reuse the trip share dialog's close rules.
   - It's `role="dialog" aria-modal="true"`, with a focus trap and the page behind it `inert`.
   - Focus moves in on open, and returns to the opening button on Done.
   - Tab order: link, Email invite, Copy message, Copy link, Done.
   - At 320 px:
     - `max-height: calc(100dvh - 32px - env(safe-area-inset-*))`, with `overflow-y: auto`
     - the URL uses `overflow-wrap: anywhere`
     - the action buttons stack full width at a 48 px minimum
     - Done stays on screen
   - "Copied" is an `aria-live="polite"` line that stays until the next copy or Done.
   - It says "If Mail doesn't open, use Copy message."
   - Email invite is a real `<a href="mailto:…">`.
   - Reset: the stored address is selectable text with **Copy address**, and To: stays empty.
   - Group: the button reads **Email this message**, with "Add the president's address in Mail."
   - The new link is kept in component state from the action result, so `enhance` never navigates the dialog away.
7. **Cancel a group link** is its own confirm dialog:
   - Escape and **Keep link** leave the link alone.
   - The confirm button names the label: "Cancel the Duval Audubon link?"
   - On success, `aria-live="polite"` says "Duval Audubon link cancelled." and focus moves to the Group links heading.

**Settings layout**

8. **User admin:**
   - Under 640 px, each user's actions stack full width, 48 px minimum.
   - New fold summaries use the 48 px `.add-user` summary style. The generic `details summary` is 44 px.
   - **No separate Usage by user list**: its counts are in each Users row.
   - Provenance and "(unverified)" are plain words. `Badge` is used only for the role.
   - "Past group links (N)" is hidden when N is 0.
9. **Account** comes first on My settings, directly under the tabs.
   - Delete my account uses the existing `details.delete-user` fold and the typed-username confirmation.
   - Admins see "Another admin removes an admin account." instead.
   - Viewers don't get the section.
   - Errors use the existing `role="alert"` at the top of Settings.
   - The Privacy link is one text link under Session, not a new card.
10. **Welcome:**
    - Its forms post to **`/welcome` actions**, which call the same server functions as the Settings actions, so no-JS users return to `/welcome#step-N` on success and failure alike.
    - Sync status ("Syncing your life list…", then the species count) is `aria-live="polite"`.
    - When a step collapses, that's announced and focus moves to the next step's heading.
    - Step 3 links to the Settings home section, with **Back to Get started** using the app's return-link pattern (unsafe return URLs rejected), and shows the saved label. MapPicker is **not** embedded.
    - On Home, viewers keep their existing sentence. Other roles are sent to `/welcome`. The card waits for both the key and the life list, with the empty-list note.

**Sign-in, Privacy and themes**

11. **Login and Privacy:**
    - **Login:** "Sign in to continue." becomes "A birding planner built around your eBird life list." The card starts at the top and the page scrolls; it's no longer centered in 100vh. Privacy is its own block link, 48 px minimum.
    - **`/privacy` signed out:** has **Back to sign in**. It uses the Settings page width, an h1 and theme tokens only. Terms links use `target="_blank" rel="noreferrer noopener"`.
12. **Themes:**
    - Signed-out `/login`, `/join`, `/invite` and `/privacy` are Light.
    - The five themes apply to `/welcome`, User admin, Account and the Home card.
    - Buttons use `--on-accent` and `--on-danger`. Status text uses `--text` or `--accent` on `--card`.
13. **Display name** on `/join` is capped at 60 characters (`maxlength` plus a server check).

## Not in scope
- Email sending, open self-registration, and changes to the family viewer.
- Closing birds' plaintext :80 proxy (a follow-up td after strict mode settles).
- Per-user caps on first-time AI enrichment. It's bounded by the number of species and is intentional (td-0753d0); a later td if spending shows it's needed.

## Files
- **New:**
  - `backend/db/migrations/0108_account_links.sql`
  - `src/lib/server/account-links.ts`, `src/lib/server/rate-limit.ts`
  - `src/lib/redact-path.ts`, `src/lib/account-messages.ts`
  - `src/routes/invite/`, `src/routes/join/`, `src/routes/welcome/`, `src/routes/privacy/`
  - `src/lib/server/testing/owner-db.ts` (test-only owner connection)
- **Edited:**
  - `src/app.html` (fragment scrub), `src/hooks.server.ts`, `src/lib/server/session.ts`, `src/lib/server/account-delete.ts`
  - `src/lib/server/client-stalls.ts`, `src/lib/nav-watch.ts`
  - `src/routes/login/+page.server.ts` and `+page.svelte`, `src/routes/settings/+page.server.ts` and `+page.svelte`
  - `src/routes/+page.svelte`, `src/routes/help/+page.svelte`
  - `deploy/nginx.conf` (443 block only), `scripts/deploy-to-DO.sh`

## Verification

**DB tests** (birds_test; own fixtures `xa-<run>`, cleanup by id; snapshot admins are never touched):
- **Personal links:**
  - stored hashed only; single use; Cancel revokes without issuing a new link
  - expired, revoked and used links are refused with nothing changed
  - concurrent: first issue, issue vs redeem, cancel vs redeem, two redeems (exactly one wins)
  - a personal link and a group link held across expiry while the lock is held are both refused
  - a pre-existing link is revoked by an admin password set
- **Group links:**
  - at cap minus one, two concurrent joins create one account
  - a username or email clash returns the seat, with no account and no session left behind
  - a session-insert failure rolls everything back
  - cancel racing the last seat
  - a group-joined user's row offers Reset link, not an invite (first sign-in recorded)
  - duplicate submit
  - push only after commit, sent to the issuer (two admins; a reassigned device; no devices; push failure; a stub sender)
- **Sessions:**
  - a stale login racing a reset or change creates no session
  - redeem, reset, change and admin set each leave the right sessions
  - change password rotates the presenting session
- **Grants, as birds_app:** insert, claim and revoke work; UPDATE of the hash or expiry and DELETE get 42501; deleting the creator sets null; deleting the target cascades.
- **Group-link cleanup:** birds_app can't delete them, so tests remove their own `signup_links` rows by exact id through a test-only owner connection. It uses `MIGRATION_PGUSER` from `.env.test`. Before connecting, it requires `BIRDS_ENV=test` and checks the resolved host, port and database are `127.0.0.1:15436/birds_test`, the same guard as `test-env.ts:22–31` (CODEX1 #11, rounds 2–3).
- **Admin deletion:** two fixture admins delete each other at the same moment, and exactly one deletion happens.
- **Account and admin actions:**
  - delete-my-account: user role only, typed confirmation, dependent-viewer and job refusals
  - `flush_cache` / `sync_gallery` refused for a user, with cached rows surviving
  - Welcome actions across an account switch get 409

**Rate limiting:**
- concurrent admissions at the cap
- unknown vs existing usernames
- a 25-join group burst passes, queueing at the busy cap
- the failure budget trips
- login and join budgets are independent
- `Retry-After` is present
- the busy cap gives 503 after its wait
- budgets are unchanged after a busy refusal and after a per-key refusal

**Unit:**
- message builders: the encoded `mailto:` URI stays at most 2,000 characters; `&`, `#` and non-ASCII names are encoded; a missing address; all three variants
- `redactPath` on every route shape
- the public-route regex: siblings, extra segments, short tokens

**The token never leaves the browser except in a POST body:**
- Playwright records every request URL and Referer while opening `/join#t=<marker>` and `/invite#t=<marker>`, including the error, redirect and signed-in cases.
- The marker must appear in none of them, nor in browser storage or a stall report.
- The history checks cover `history.state`, not just the address bar, and storage. After a refresh, the page asks for the original link.
- A retryable error (a taken username, a password typo) is corrected and resubmitted with the original link still working.
- `pageshow` with `persisted` re-runs the check.
- After the phone test, `grep` on the droplet finds the marker in neither nginx log nor in the PM2 logs.

**Browser** (Playwright Chromium and WebKit; 1280, 390 and 320 px; 5 themes; keyboard; no-JS):
- group link → `/join` → Welcome → save key → Home
- personal invite → `/invite` → Welcome
- reset link; change password; Privacy while signed out; a signed-in browser, and a viewer, opening a join link, signing out in place, and joining
- Users rows show the right buttons for each state; the link dialog doesn't close on a backdrop tap or Escape; Copy shows "Copied"; cancelling a group link asks to confirm
- on `/welcome`, saving the eBird sign-in starts the sync, and Skip goes Home
- 25 overlapping valid joins with the first four hashes held briefly: all 25 succeed. A genuinely exhausted failure budget gives 429.
- iOS Simulator: `/join` and `/welcome` (password autofill, 16 px inputs)

**Gates:** `npm run check`, build, `git diff --check`, the full suite, CODEX1 code review, then AGY4 UI and copy review, then `td review`.

**Deploy order:**
1. Slice 1, in its own deploy, with TLS steps 1–8 each on Gaylon's go.
2. Slice 2.
3. Gaylon's real phone test: a group link with one seat, sent to himself, joined as a throwaway user, then deleted. On the iPhone, tap the link both from Mail and from Messages, with Birds installed to the Home Screen. Record which one opens it (Safari or the installed app) and which account is active (CODEX1 #4, round 3).

## Review log

**CODEX1 round 1 (2026-11-29), 14 findings, all accepted:**

| # | Finding | Fix |
|---|---|---|
| 1 | Tokens leak through telemetry sinks | `redactPath` at every sink; marker test |
| 2 | Login can mint a session after a reset | locked hash recheck, then the session in one transaction |
| 3 | Reset issuance didn't actually lock anyone out | issuance no longer claims to sign out; change password rotates the session |
| 4 | Personal-link lifecycle not fully serialized | target lock on every step; atomic user + invite creation |
| 5 | `deleteAccount` refuses self; last-admin race | self-delete for the user role only, through a separate entry point |
| 6 | `flush_cache` open to every user | admin audit (1d) |
| 7 | Unverified email used for resets | marked unverified; admin confirms the recipient |
| 8 | TLS rollout on a shared droplet | staged rollout, default-vhost guard, deploy rollback, sibling baselines |
| 9 | Rate-limiter semantics | reserve/release, non-evictable global, busy cap, separate join budgets |
| 10 | Lock-then-clock; conflicts must throw to roll back | `clock_timestamp()` read after the locks; throw out of `withTransaction` |
| 11 | Migration details | table order, CHECKs, sequence grants, birds_app tests |
| 12 | Onboarding while signed in; wrong-account saves | `/welcome` guard; `accountId` check; signed-in screen |
| 13 | Privacy accuracy; sharing audience; provenance | Slice 1 wording, 1f, `account_origin` |
| 14 | Push recipient | the issuer, re-read before send |

**CODEX1 round 2 (2026-11-29):** #2, #3, #6, #10, #12 and #14 were confirmed closed. Changes for the rest:

| # | Remaining issue | Fix |
|---|---|---|
| 1 | nginx's error log can still include the request line | the token moves to the URL fragment, which the server never sees; Playwright request audit plus a droplet log grep |
| 4 | Cancel created a new link; a group join didn't record first sign-in | Cancel only revokes; the join sets `last_login_at` |
| 5 | Admin-target deletion could still remove the last two admins | lock all admin rows in id order, then recheck the actor and the remaining count |
| 7 | An editable address was the only identity check for resets | the Reset dialog leaves To: empty; the encoded URI is capped at 2,000 |
| 8 | IPv6 default and the trust anchor | a default reject block for each new socket; `--cacert` with the Origin CA root |
| 9 | Refused attempts used up the budget | released on a busy or bucket refusal; a 10 s wait for a busy slot |
| 11 | Columns that allowed NULL; test cleanup | NOT NULL on timestamps and hashes; tests clean up through an owner connection |
| 13 | Trip audiences; deletion wording for admins and viewers | Privacy covers both |

**CODEX1 round 3 (2026-11-29):** #4, #5 and #7 closed; #1 closed for direct links. Changes:

| # | Issue | Fix |
|---|---|---|
| 1 | Reserving budget first starves a 25-person burst | wait for an argon2 slot first, then reserve, then refund on success |
| 2 | A native POST under no-referrer sends `Origin: null`; a validation error loses the token | every request is an enhanced fetch; no `no-referrer` (the fragment is never in the Referer) |
| 3 | Kit records the original URL in `history.state` | an inline `app.html` script removes the fragment before Kit starts; refresh and bfcache handling |
| 4 | SameSite=Strict signed-in handoff; viewers | a server-side session gate on check and submit; viewer allowlist; in-place sign-out; real iPhone Mail and Messages test |
| 5 | Step 4 contradicted the baselines | unknown-SNI refusal only on new sockets |
| 6 | Owner test connection guard | checks the destination as well as `BIRDS_ENV` |
| 7 | Privacy claimed all link tokens are removed from diagnostics | 1g redacts the trip field-sheet token in the timing log |

**AGY4 (2026-11-29), UX and copy, 12 findings, all accepted:**

| # | Finding | Fix |
|---|---|---|
| 1 | Old Add a user / Set password sit beside the new flows | new order on the tab; manual paths collapsed and renamed |
| 2 | Per-row buttons unclear | state table with explicit labels |
| 3 | Group-link dialog wording; clutter from old links | group wording, confirm before cancel, Past group links fold |
| 4 | Username and email confusion | input attributes and help text |
| 5 | eBird keygen form asks for a project | step-by-step wording |
| 6 | Sync is two clicks; CSV is a `.zip`; Home with an empty list | save starts the sync; Life List CSV first; Skip link; Home card checks both |
| 7 | Invite step order; forwarding the group message | link first, then the checklist; text the president can forward; about 1,100 characters |
| 8 | Privacy jargon; contact on a public page | plain wording; cookies line; no raw contact details |
| 9 | Reset message missing the username | username plus "ignore if you didn't ask" |
| 10 | Dialog lost on a stray tap; no copy feedback | Done-only close; "Copied" |
| 11 | Lost-link wording; login page invite note | separate lost-link screen; combined login line |
| 12 | Two full user lists; no-JS scope on /welcome | Usage folded into the Users rows; minimal no-JS |

**GROK2 (2026-11-29), UI/UX, 16 findings (12 must-fix, 4 nice-to-have), all accepted.** They're folded into "UI/UX requirements (GROK2)" above: items 1–12 there match its must-fixes; 13–16 are in 2 (specific full/expired wording), 13 (display-name cap), 8 (hide an empty Past fold) and 9 (Privacy as a text link).

**Found while building (2026-11-29):** in PostgreSQL, a `SELECT … FOR UPDATE` computes its columns **before** it waits for the row lock. So `expires_at <= clock_timestamp()` in that same statement reads the clock too early, and a group join waiting on a locked link succeeded after the link expired. The test "a group link that expires while it is locked is refused" caught it. The fix: lock in one statement, then read the clock in the next. Both link types now do this.

## As built (2026-11-29): where the code differs from the plan above

- **Routes are `/join` and `/invite`, with no `[token]` segment.** The token travels only in the fragment (`#t=…`). An inline script in `src/app.html` scrubs it before hydration, and the page posts it in an enhanced same-origin fetch. So the "exact public-route regex" and the token-redacting nginx `log_format` aren't needed: no request line ever carries a token. `PUBLIC_PATHS` lists `/join`, `/invite` and `/privacy` exactly.
- **Shared server modules:**
  - `src/lib/server/account-link-pages.ts` holds the check, sign-out, join and redeem actions for both pages.
  - `src/lib/server/ebird-setup.ts` holds saving the API key and eBird sign-in, queueing a sync, and importing a CSV (`.zip` refused), for both Settings and `/welcome`.
- **`redactPath` replaces trip field-sheet tokens with `redacted`.** The stall-report path check rejects brackets, so it isn't `[link]`. It's used in the perf log and in `pathOrNull`.
- **Job cancel ownership.** Before, any signed-in user could cancel any job (`/api/jobs/[id]/cancel`). Now an admin can cancel any job, and everyone else only their own (403 `not_yours`). Hotspots & data shows Cancel to match. This was found while adding outside users.
- **Settings `returnTo`.** Step 3 on `/welcome` links to `/settings?returnTo=%2Fwelcome#home-location`. Only that exact value shows "← Back to Get started" (to `/welcome#step-3`); any other value is ignored.
- **The link dialog also opens from a plain form result.** If the admin taps Invite or Create link before Settings has finished loading, the form posts normally, and the page opens the dialog from its form result. Each link opens the dialog at most once per page.
- **Focus returns in the same tick as `close()`**, in both the link dialog and the cancel-confirm dialog. The `close` event fires later, and until then focus sat on a button that was no longer shown (browser pass, Chromium and WebKit).
- **The deploy-script fix (Slice 1, step 3) is built.** `scripts/deploy-to-DO.sh` works in four steps:
  1. **Preflight, changing nothing:** the conf must be a regular file, and the enabled entry a symlink to it (or absent).
  2. **Snapshot, then arm the rollback before the first change.** The rollback runs on any exit while armed, including INT, TERM, and HUP from a dropped ssh link.
  3. **Stage in `sites-available` and rename into place**, so nginx never reads a partial file or a temporary link.
  4. **Plain `nginx -t`, reload, disarm.**

  A missing enabled link is repaired even when the checksum matches. Thirteen cases were simulated locally with fake `nginx`, `systemctl`, `ln` and `mv` shims: success, test and reload failures, a failed first install, link repair, cp and ln failures, a TERM during `nginx -t`, link drift, and a symlinked conf.
- **Not built yet: the nginx 443 block (Slice 1, steps 1–2 and 4–8).** It references the Origin CA certificate, so it can only go in after the certificate is staged on the droplet. Each step still needs Gaylon's go.
- **Proposed deploy order (replaces the one under Verification):**
  1. One code deploy of everything above (Slices 1b–1f and 2). Nothing outside invite and join changes for current users, except the Account section, the job-cancel rule and the login line.
  2. The TLS steps, each on Gaylon's go.
  3. The first real invitation, sent only after Full (strict) is verified.

  Until then, no group link or invite goes out.

**CODEX1 code review (2026-11-29), 14 findings: 13 fixed, 1 partly declined.**

| # | Finding | Fix |
|---|---|---|
| 1 | Deploy nginx block: a cp or ln failure before rollback, a partial file, link drift | Preflight; snapshot before arming; staged rename; EXIT/INT/TERM/HUP rollback; link reconciled on a checksum match; 13-case simulation |
| 2 | Tests reaching shared data | `shared-actions.test.ts` stubs `$lib/db` and the gallery sync; the join test stubs the push transport |
| 3 | A stale Settings tab saving into another account | `accountId` bound on save_api_key, save_login, clear_api_key, clear_login, sync_lifelist, import_csv and save_home (409 on a mismatch) |
| 4 | Job-cancel owner check outside the write | `requestCancel(…, { ownJobsOnly })` puts the owner predicate in the UPDATE; `not_yours` returns 403 |
| 5 | Join push device read once for the whole loop | Device, keys, owner and admin role rechecked before each send; reassignment test |
| 6 | A gallery URL is the only guard on the shared photo index | Settings sync_gallery, and Photos refresh and override, are admin-only; their controls are hidden from others |
| 7 | A second link in the same tab | In `app.html`, a `hashchange` on /join or /invite with `#t=` reloads, so the new token is scrubbed and taken fresh; browser check |
| 8 | Encoded share paths escaping redaction | The log uses the resolved route; `redactPath` matches decoded segments and returns `/redacted` for an undecodable path; perf-line integration test |
| 9 | Unbounded slot wait queue | `Slots(max, maxWaiting = 64)`; a full queue is busy at once and uncharged |
| 10 | A charge on infrastructure exceptions | Refund unless the work returns `charge: true`; change_password sends Retry-After |
| 11 | Inconsistent "unverified" email label | Every stored address shows "(unverified)" in User admin. On /join and Account the note reads "It isn't verified, and Birds never sends email." (re-review: kept, per the plan's lines on Join and Account) |
| 12 | No-JS gaps | Welcome's two life-list ways are native `<details>`. Settings shows a link made by a plain post in a `<noscript>` card. **Declined:** a no-JS group-link cancel, because Settings already needs JavaScript (map picker, jobs, dialogs). |
| 13 | Emoji truncation; an unchecked final mailto | Code-point cap and well-formed text; `mailtoFor` returns null when even the shortest message is too long, and the dialog then offers Copy only |
| 14 | Partial or failed sync hidden behind an existing list | Welcome returns `syncError` and `syncPartial` apart from the count and shows them beside the list |

**CODEX1 code re-review (2026-11-29): 5 of 14 resolved; follow-ups fixed.**

| # | Follow-up | Fix |
|---|---|---|
| 1 | A failed restore copy still tested, reloaded and deleted the snapshot; overlapping deploys | The snapshot is `…birds-prev` next to the conf. Every restore step is checked; on failure there's no test or reload, the snapshot is kept and its path printed. A `flock` on `/run/lock/birds-nginx-deploy.lock` comes before preflight. Leftover snapshot or staging files stop the run. The simulation covers 16 cases. |
| 3 | Reveal key, Test login and push enrollment not bound | `staleAccount` on reveal_api_key, test_login and save_push_sub. Push sends the `accountId` captured before the permission prompt. |
| 4 | Recurring pre-read answered 200 for someone else's job | The recurring exclusion is in the UPDATE (`type <> ALL`). On zero rows, a job that isn't yours is `not_yours` first. |
| 6 | Opening Photos lazily refreshed the shared index | Only an admin's visit calls `refreshGalleryIfStale`; others read the cache. Test added. |
| 7 | Reload left the fragment visible until the new document ran | In-document now: `app.html` takes the token, scrubs the URL and fires `birds:link-token`. /join and /invite drop the old link's state; a generation counter discards stale check and submit results. Browser check with two valid links: in place, fresh form, no fragment, not in `history.state`. |
| 8 | Share tokens inside error text | `cleanError` replaces `/share/trip/<token>` and blanks any token-like run of 32 or more characters, in the browser and at ingestion. Canaries added. |
| 10 | `verifyPassword` turned verifier failures into "wrong password" | A non-argon2 stored value is false. A verifier failure on a well-formed hash throws `PasswordCheckError`; login and change_password answer 503, uncharged. Tests added. |
| 11 | The member-facing note conflicted with the plan | Restored on /join and Account: "It isn't verified, and Birds never sends email." |
| 12 | No-JS group-link cancel (the decline was reversed) | Before hydration or with no JS, each row is a native `<details>` confirm with a POST form; after hydration, the dialog as before. Browser check with JS off. |
| 13 | Copy refused with no visible message | On a clipboard failure for the message, a readonly textarea shows the body, focused and selected. Browser check. |

**CODEX1 code review, round 3 (2026-11-29): #4, #6, #10, #11 and #13 verified; follow-ups fixed.**

| # | Follow-up | Fix |
|---|---|---|
| 1a | Checksum read before the lock; a racing deploy could see a rolled-back staged file as "unchanged" | The lock is taken first. Under it, the remote source is copied to staging and that copy is hashed against the installed conf. The local checksum and its ssh variable are gone. |
| 1b | Snapshot deleted after a failed post-restore test or reload | The snapshot is removed only when restore, `nginx -t` and reload all succeed. Otherwise it's kept, or a first install gets a `…birds-recovery` marker, and preflight stops on either. The simulation covers 18 cases. |
| 3 | Radius, alerts, Test push and Remove device not bound | `staleAccount` on save_radius, save_alerts, test_push and remove_push_sub, with hidden `accountId` on their forms. Tests added. |
| 7 | Kit's popstate saw the fragment first | The scrub runs on capture-phase popstate (hashchange is a fallback). Browser check: a non-capture popstate listener sees the URL already scrubbed. |
| 8 | Percent-encoded path and credential in error text | `cleanError` decodes `%XX` runs before the redaction rules. Canaries cover the fully encoded path and token. |
| 12 | Hydration swapped out an open no-JS confirmation | One native `<details>` per row ("Cancel link…" → warning → "Cancel the X link"), the same before and after hydration; submission is enhanced. The modal confirm dialog is gone. Browser check: a confirmation opened with hydration held back stays open. **A UI change from GROK2's dialog; it goes to AGY4 and Gaylon.** |

**CODEX1 code review, round 4 (2026-11-29): staged checksum, Settings binding, popstate scrub and the single disclosure verified; 4 follow-ups fixed.**

| # | Follow-up | Fix |
|---|---|---|
| 1 | The lock was taken after pull, install, build and migrate | The deploy lock `/run/lock/birds-deploy.lock` is taken at the very top of the remote shell and held through the health gate. The nginx block no longer takes its own. Whole-script simulation: a second deploy exits before any git, npm, node, pm2, nginx or systemctl call. |
| 2 | A first install killed between the rename and the test left no marker | The `…birds-recovery` marker is written and checked before the first live change on a first install. It's removed only after a clean install or a fully verified rollback. Simulation: `kill -9` mid-test leaves the marker (first install) or the snapshot (changed conf). |
| 3 | Undecodable `%` runs kept verbatim; a weak negative assertion | An undecodable run becomes "…". Exact expected text is checked through `cleanError`, through parse after cleaning, and through parse alone. |
| 4 | The heading's focus outline was suppressed | `h2:focus` gets a 2px accent outline, as on Get started. |

**CODEX1 code review, round 5 (2026-11-29): the round-4 fixes verified; 2 follow-ups fixed.**

| # | Follow-up | Fix |
|---|---|---|
| 1 | Decoding `%20` before the query cut leaked query words ("Pond") | URL-to-path and the query cut run on the raw text first. Then each whitespace-separated token with escapes is decoded whole; an undecodable token becomes "…", and a `?` or `#` that decoding reveals cuts the rest of that token. Exact-output tests cover absolute and relative queries with `%20`, and a `%3F`-hidden query. |
| 2 | Leftover marker or snapshot found only after pull, build and migrate | Right after the deploy lock, before `cd`/checkout, the remote shell stops on any leftover `.birds-recovery`, `.birds-prev`, `.birds-new`, `.birds-restore` or `.birds-link-new`. Whole-script simulation: a retry with a marker or a snapshot left makes no git, npm, node, pm2, nginx or systemctl call. |

**CODEX1 code review, round 6 (2026-11-29): round-5 fixes verified; 2 follow-ups fixed.**

| # | Follow-up | Fix |
|---|---|---|
| 1 | Encoded multiword credential kept its trailing words | The credential-label rule also runs on the raw text, before decoding, while the value's boundary holds. Inside each decoded token, a revealed `label=` or `label:` takes the rest of the token. Exact-output tests at all three boundaries: `password=Hunter%20two%20three`, `%70assword=…`, `api%5Fkey%3D…`. |
| 2 | Invalid conf or link noticed only after the migration | Right after the deploy lock, before checkout, the conf must be a regular file (or absent) and the enabled entry a symlink to it (or absent); the nginx block repeats the check. Whole-script simulation: link drift (a regular file in `sites-enabled`) and a non-file conf both stop with no git, npm or migration call. |

**CODEX1 code review, round 7 (2026-11-29): round-6 fixes verified; 2 follow-ups fixed.**

| # | Follow-up | Fix |
|---|---|---|
| 1 | An encoded `label=` ending its token, with the value after a space, kept the value visible | `CREDENTIAL_IN_TOKEN` cuts only when a value starts inside the token (`\S` after the separator). A bare `label=` is left for the whole-message pass, which takes the value after the space, quoted or not. Exact-output tests at all three boundaries. |
| 2 | A relative enabled link (`../sites-available/…`) blocked every deploy | `nginx_link_is_ours()` resolves the link target relative to the link's own folder and compares physical paths (the conf may be absent on a first install). It's used before checkout and in the nginx block. Simulation: a correct relative link proceeds; a wrong one stops before checkout. |

**CODEX1 code review, round 8 (2026-11-29): round-7 fixes verified; 2 follow-ups fixed.**

| # | Follow-up | Fix |
|---|---|---|
| 1 | A quoted value that opened in an encoded token and ran past a space lost its opening quote | `cutCredentialInToken`: if the value opens a quote with no closing quote in that token, the token is left whole for the message-wide pass, which reads a quoted value to its closing quote (or the end). Exact-output tests: `%22…` and `%27…` spanning a space, and a value opened and closed in one token. |
| 2 | A trailing-slash link target passed the name check | `nginx_link_is_ours` rejects directory-form targets (`…/`, `…/.`, `…/..`). With the conf present, the link must open that same regular file (`-f` and `-ef`); only before a first install is a dangling link judged by name. Simulation: trailing slash refused before checkout and with an unchanged conf; a first install with a pre-existing link proceeds. |

**CODEX1 code review, round 9 (2026-11-29): round-8 fixes verified. "Neither remaining finding warrants blocking release." Both low findings were fixed anyway.**

| # | Finding (exposure) | Fix |
|---|---|---|
| 1 | An escaped quote counted as closing a quoted value (needs a hand-built credential in an uncaught error; no producer in our flows) | `closesQuote()` skips escaped characters, matching the message-wide matcher. Exact-output test. |
| 2 | An enabled link to a hard-link alias of the conf passed the inode check (needs someone to arrange it on the droplet) | With the conf present, the link must pass `-f` and `-ef` and also name the conf by its resolved path. The simulation refuses the alias. |

CODEX1 review closed after 9 rounds. Next: the AGY4 UI and copy review.

**AGY4 UI and copy review of the built code (2026-11-29): 3 must-fix, 5 should-fix, 3 nice-to-have; all fixed.** Clean as built: /login, /privacy, /join (every state, both engines), the /invite reset variant, and the message texts.

| # | Finding | Fix |
|---|---|---|
| 1 | Account fold fields stretched about 200px tall | `.account-fold .create-form label/input { flex: 0 0 auto }`. Browser check: field height 48px. |
| 2 | Link dialog pinned to the top-left (global margin reset) | `.link-dialog { margin: auto }`. Browser check: centred. |
| 3 | A long email overflowed User admin | `overflow-wrap: anywhere` on `.user-row .name` and `.meta`. Long-email fixture; 320px no-sideways-scroll check. |
| 4 | Cancel fold-out summary misaligned; no "keep" cue | Summary centred. The red-bordered panel shows "Keep the link" while open (CSS-only, so it works without JS). Browser check. |
| 5 | "Welcome, X.This link…" | `{' '}` after the sentence. |
| 6 | Copy address 40px, indented; the copied line cramped | 48px; `.stored` is a wrapping flex with a gap; a margin above `.copied`. |
| 7 | Invite someone wrapped oddly; user-row Cancel link looked primary | Invite someone stacks in a column (button full width on phones); Cancel link uses `class="secondary"`. |
| 8 | Back link off-screen after jumping to #home-location | A second "← Back to Get started" under Save home when `returnTo=/welcome`. Browser check. |
| 9 | Used-invite note touched the Sign in button | `.button + .muted { margin-top: 12px }`. |
| 10 | Failed sync looked like a note | The status line takes `.err` when the last sync failed. |
| 11 | "the president's address" | "the recipient's address". |
