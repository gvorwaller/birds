import { fail, redirect } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import { query } from "$lib/db";
import { decryptSecret } from "$server/crypto";
import { getEbirdApiKey } from "$server/ebird";
import { testEbirdLogin, invalidateEbirdSession } from "$server/ebird-account";
import { syncGallery } from "$server/gallery";
import {
  sendWebPush,
  validPushEndpoint,
  validPushKeys,
  vapidPublicKey,
  sanitizeDeviceLabel,
  platformFromEndpoint,
  PushError,
  type PushSubscriptionRow,
} from "$server/push";
import { createHash } from "node:crypto";
import {
  DEFAULT_SCAN_INTERVAL_MIN,
  SCAN_INTERVAL_OPTIONS_MIN,
  isScanIntervalMin,
  scanIntervalLabel,
} from "$lib/need-alerts-policy";
import { ownerGalleryUrl } from "$server/access";
import { hashPassword, PasswordCheckError, verifyPassword } from "$server/auth";
import { deleteAccount, deleteOwnAccount, type DeleteAccountRefusal } from "$server/account-delete";
import {
  AccountClash,
  cancelLink,
  cancelSignupLink,
  cleanEmail,
  createSignupLink,
  inviteUser,
  issueLink,
  linkUrl,
  listSignupLinks,
  passwordProblem,
  setPasswordByAdmin,
  USERNAME_RE,
} from "$server/account-links";
import { withTransaction } from "$lib/db";
import { importCsv, queueLifeListSync, saveApiKey, saveEbirdLogin } from "$server/ebird-setup";
import { createSession, SESSION_COOKIE_NAME } from "$server/session";
import { SESSION_COOKIE_OPTS } from "../../hooks.server";
import {
  ARGON_SLOTS,
  ARGON_WAIT_MS,
  guardedAttempt,
  PASSWORD_CHANGE_PER_USER,
} from "$server/rate-limit";
import {
  normalizeNearMeRadiusKm,
  radiusSelectOptionsKm,
  validateNearMeRadiusKm,
} from "$lib/near-me-radius";

// Stable non-capability handle for one enrolled device: the endpoint's hash
// prefix. Safe to send to the page (unlike the endpoint itself) and lets the
// browser mark "this device" by hashing its own subscription locally.
function deviceKey(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex").slice(0, 16);
}

export const load: PageServerLoad = async ({ locals, url }) => {
  const userId = locals.user!.id;
  const isAdmin = locals.user!.role === "admin";
  const isUserTab = isAdmin && url.searchParams.get("tab") === "users";
  const hasGallery = (await ownerGalleryUrl(userId)) != null;

  // Admin-only user management (provisioning family accounts).
  const users = isUserTab
    ? (
        await query<{
          id: number;
          username: string;
          display_name: string;
          role: string;
          views_user_id: number | null;
          gallery_url: string | null;
          last_login_at: string | null;
          seen_count: string;
          trip_count: string;
          email: string | null;
          account_origin: string | null;
          joined_label: string | null;
          link_purpose: string | null;
          link_expires_at: Date | null;
          link_expired: boolean | null;
        }>(
          // td-4acf1a: email, how the account came to be, and its open link.
          `SELECT u.id, u.username, u.display_name, u.role, u.views_user_id,
                  u.gallery_url, u.last_login_at,
                  COALESCE(seen.n, 0) AS seen_count,
                  COALESCE(trips.n, 0) AS trip_count,
                  u.email, u.account_origin, g.label AS joined_label,
                  l.purpose AS link_purpose, l.expires_at AS link_expires_at,
                  l.expires_at <= now() AS link_expired
             FROM users u
             LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM seen_species GROUP BY user_id) seen ON seen.user_id = u.id
             LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM trips GROUP BY user_id) trips ON trips.user_id = u.id
             LEFT JOIN signup_links g ON g.id = u.joined_via
             LEFT JOIN account_links l ON l.user_id = u.id AND l.used_at IS NULL AND l.revoked_at IS NULL
             ORDER BY u.id`,
        )
      ).rows
    : [];
  // The admin may assign viewers only to accounts that own their data. A
  // viewer can never become another viewer's scope, and this list never leaves
  // the admin-only Settings loader.
  const viewerOwners = users
    .filter((u) => u.role === "admin" || u.role === "user")
    .map((u) => ({ id: u.id, display_name: u.display_name, username: u.username }));

  const [
    ebird,
    user,
    taxCount,
    seenBySource,
    photoStats,
    cacheStats,
    tripStats,
    alertPrefs,
    pushDevices,
    signupLinks,
    account,
  ] = await Promise.all([
    query<{
      api_key_set: boolean;
      login_set: boolean;
      login_username_enc: string | null;
      life_list_synced_at: string | null;
      life_list_status: string | null;
      life_list_error: string | null;
    }>(
      `SELECT api_key_enc IS NOT NULL AS api_key_set,
			        (login_username_enc IS NOT NULL AND login_password_enc IS NOT NULL) AS login_set,
			        login_username_enc,
			        life_list_synced_at, life_list_status, life_list_error
			   FROM user_ebird WHERE user_id = $1`,
      [userId],
    ),
    query<{
      home_lat: number | null;
      home_lon: number | null;
      home_label: string | null;
      home_google_place_id: string | null;
      near_me_radius_km: number | null;
      share_life_list: boolean;
      bow_subscriber: boolean;
    }>(
      `SELECT home_lat, home_lon, home_label, home_google_place_id, near_me_radius_km, share_life_list,
              bow_subscriber
			   FROM users WHERE id = $1`,
      [userId],
    ),
    query<{ n: string; newest: string | null }>(
      "SELECT COUNT(*) AS n, MAX(fetched_at)::text AS newest FROM taxonomy_cache",
    ),
    query<{ source: string; n: string }>(
      "SELECT source, COUNT(*) AS n FROM seen_species WHERE user_id = $1 GROUP BY source",
      [userId],
    ),
    query<{ total: string; matched: string; newest: string | null }>(
      `SELECT COUNT(*) AS total, COUNT(species_code) AS matched, MAX(fetched_at)::text AS newest FROM photo_links`,
    ),
    query<{ cache_rows: string; cache_newest: string | null }>(
      `SELECT COUNT(*) AS cache_rows, MAX(fetched_at)::text AS cache_newest FROM ebird_cache`,
    ),
    query<{ trips: string; stops: string }>(
      `SELECT COUNT(DISTINCT t.id) AS trips, COUNT(s.id) AS stops
			   FROM trips t
			   LEFT JOIN trip_stops s ON s.trip_id = t.id
			  WHERE t.user_id = $1`,
      [userId],
    ),
    query<{
      enabled: boolean;
      radius_km: number;
      realert_days: number;
      scan_interval_min: number;
    }>(
      `SELECT enabled, radius_km, realert_days, scan_interval_min
         FROM user_alert_prefs WHERE user_id = $1`,
      [userId],
    ),
    query<{ endpoint: string; device_label: string | null; created_at: string }>(
      `SELECT endpoint, device_label, created_at::text
         FROM push_subscriptions WHERE user_id = $1
        ORDER BY created_at`,
      [userId],
    ),
    isUserTab ? listSignupLinks() : Promise.resolve([]),
    query<{ email: string | null; account_origin: string | null }>(
      `SELECT email, account_origin FROM users WHERE id = $1`,
      [userId],
    ),
  ]);

  const row = ebird.rows[0];
  // The eBird username is an identifier (low-sensitivity) — show it so the
  // user can confirm which account is saved. The password is never returned.
  let loginUsername: string | null = null;
  if (row?.login_username_enc) {
    try {
      loginUsername = decryptSecret(row.login_username_enc);
    } catch {
      loginUsername = null;
    }
  }

  return {
    accountId: userId,
    shareLifeList: user.rows[0]?.share_life_list ?? false,
    bowSubscriber: user.rows[0]?.bow_subscriber ?? false,
    ebird: {
      api_key_set: row?.api_key_set ?? false,
      login_set: row?.login_set ?? false,
      login_username: loginUsername,
      life_list_synced_at: row?.life_list_synced_at ?? null,
      life_list_status: row?.life_list_status ?? null,
      life_list_error: row?.life_list_error ?? null,
    },
    home: user.rows[0] ?? {
      home_lat: null,
      home_lon: null,
      home_label: null,
      home_google_place_id: null,
      near_me_radius_km: null,
    },
    alerts: alertPrefs.rows[0] ?? {
      enabled: false,
      radius_km: 40,
      realert_days: 7,
      scan_interval_min: DEFAULT_SCAN_INTERVAL_MIN,
    },
    // Per device: label (or platform fallback), enrolled date, and a hash
    // key — the endpoint itself is capability material and never leaves the
    // server.
    pushDevices: pushDevices.rows.map((d) => ({
      key: deviceKey(d.endpoint),
      label: d.device_label ?? platformFromEndpoint(d.endpoint),
      labeled: d.device_label != null,
      // ISO at the boundary — PG's DateStyle text happens to parse in
      // today's WebKit, but don't depend on it (GROK).
      created_at: new Date(d.created_at).toISOString(),
    })),
    pushDeviceCount: pushDevices.rows.length,
    // The PUBLIC half of the VAPID pair — safe to expose; the browser needs
    // it as applicationServerKey to subscribe.
    vapidPublicKey: vapidPublicKey(),
    // Settings is the single explicit persistence surface for the saved search
    // radius now that Home's implicit save-on-change action is gone.
    radiusKm: normalizeNearMeRadiusKm(user.rows[0]?.near_me_radius_km),
    radiusOptionsKm: radiusSelectOptionsKm(
      normalizeNearMeRadiusKm(user.rows[0]?.near_me_radius_km),
    ),
    taxonomyCount: Number(taxCount.rows[0]?.n ?? 0),
    taxonomyNewest: taxCount.rows[0]?.newest ?? null,
    seenBySource: seenBySource.rows.map((r) => ({
      source: r.source,
      n: Number(r.n),
    })),
    photoTotal: hasGallery ? Number(photoStats.rows[0]?.total ?? 0) : 0,
    photoMatched: hasGallery ? Number(photoStats.rows[0]?.matched ?? 0) : 0,
    photoNewest: hasGallery ? (photoStats.rows[0]?.newest ?? null) : null,
    cacheRows: Number(cacheStats.rows[0]?.cache_rows ?? 0),
    cacheNewest: cacheStats.rows[0]?.cache_newest ?? null,
    tripCount: Number(tripStats.rows[0]?.trips ?? 0),
    tripStopCount: Number(tripStats.rows[0]?.stops ?? 0),
    hasGallery,
    isAdmin,
    selfId: userId,
    // td-4acf1a: Settings → Account.
    account: {
      role: locals.user!.role,
      username: locals.user!.username,
      email: account.rows[0]?.email ?? null,
    },
    signupLinks,
    viewerOwners,
    users: users.map((u) => ({
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      role: u.role,
      views_user_id: u.views_user_id,
      has_gallery: !!u.gallery_url,
      last_login_at: u.last_login_at,
      seen_count: Number(u.seen_count),
      trip_count: Number(u.trip_count),
      email: u.email,
      account_origin: u.account_origin,
      joined_label: u.joined_label,
      open_link: u.link_purpose
        ? {
            purpose: u.link_purpose as "invite" | "reset",
            expires_at: (u.link_expires_at as Date).toISOString(),
            expired: !!u.link_expired,
          }
        : null,
    })),
  };
};

async function ensureEbirdRow(userId: number): Promise<void> {
  await query(
    `INSERT INTO user_ebird (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
    [userId],
  );
}

/** Settings → User admin refusal copy for `deleteAccount` (td-12bd33). */
function deleteRefusal(r: DeleteAccountRefusal) {
  switch (r.reason) {
    case "self":
      return fail(400, { error: "You can't delete your own account." });
    case "not_found":
      return fail(404, { error: "That account no longer exists." });
    case "confirm":
      return fail(400, { error: "Type the account's username exactly to confirm. Nothing was deleted." });
    case "viewers":
      return fail(409, {
        error: `${r.viewers.join(", ")} ${r.viewers.length === 1 ? "shows" : "show"} this account's life list. Choose another owner for ${r.viewers.length === 1 ? "that viewer" : "those viewers"}, or delete ${r.viewers.length === 1 ? "it" : "them"}, first. Nothing was deleted.`,
      });
    case "running":
      return fail(409, {
        error: "One of this account's jobs is running. Try again when it finishes (Hotspots & data shows it). Nothing was deleted.",
      });
    case "system_jobs":
      return fail(409, {
        error: "This account runs the app's scheduled background jobs (species data, alerts, tag checks), so it can't be deleted.",
      });
    case "busy":
      return fail(409, { error: "A job for this account started while deleting. Nothing was deleted; try again." });
    case "actor_gone":
      return fail(409, { error: "Your account changed. Reload Settings. Nothing was deleted." });
    case "last_admin":
      return fail(409, { error: "This is the last admin account, so it can't be deleted." });
    case "not_allowed":
      return fail(403, { error: "Admin and family-viewer accounts are deleted by an admin. Nothing was deleted." });
  }
}

/**
 * td-4acf1a (CODEX1 code #3 and re-review #3): forms that read or write this
 * account's own eBird setup, home, radius, alerts or push devices carry the
 * account the page was drawn for (push: the account that started enrolling). A tab left open
 * across a sign-out and a different sign-in is refused instead of saving
 * into whoever is signed in now. Same rule as /welcome.
 */
function staleAccount(locals: App.Locals, form: FormData) {
  if (form.get("accountId") !== String(locals.user!.id))
    return fail(409, { error: "Your account changed. Reload Settings before saving." });
  return null;
}

export const actions: Actions = {
  share_life_list: async ({ locals, request }) => {
    if (!locals.user) return fail(401, { error: "Sign in to change sharing." });
    if (locals.user.role === "viewer")
      return fail(403, {
        error: "Only the life-list owner can change sharing.",
      });
    const form = await request.formData();
    if (form.get("accountId") !== String(locals.user.id))
      return fail(409, {
        error: "Your account changed. Reload Settings before saving.",
      });
    const choice = form.get("share_life_list");
    if (choice !== null && choice !== "on")
      return fail(400, { error: "Choose whether to share your life list." });
    await query("UPDATE users SET share_life_list=$1 WHERE id=$2", [
      choice === "on",
      locals.user.id,
    ]);
    return {
      ok: true as const,
      message:
        choice === "on"
          ? "Your life list is now shared with signed-in Birds users."
          : "Life-list sharing is off. Existing family access is unchanged.",
    };
  },
  // Personal (td-9308e2): saved on the signed-in account, never its data
  // owner. Read-only viewers can't reach Settings (hooks.server.ts).
  bow_subscriber: async ({ locals, request }) => {
    if (!locals.user) return fail(401, { error: "Sign in to change this setting." });
    const form = await request.formData();
    if (form.get("accountId") !== String(locals.user.id))
      return fail(409, {
        error: "Your account changed. Reload Settings before saving.",
      });
    const choice = form.get("bow_subscriber");
    if (choice !== null && choice !== "on")
      return fail(400, { error: "Choose whether you subscribe to Birds of the World." });
    await query("UPDATE users SET bow_subscriber=$1 WHERE id=$2", [
      choice === "on",
      locals.user.id,
    ]);
    return {
      ok: true as const,
      message:
        choice === "on"
          ? "Species pages now link to Birds of the World."
          : "Birds of the World links are off.",
    };
  },
  save_api_key: async ({ locals, request }) => {
    const form = await request.formData();
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    const r = await saveApiKey(locals.user!.id, form.get("api_key"));
    return r.ok ? { ok: true as const, message: r.message } : fail(r.status, { error: r.error });
  },

  save_login: async ({ locals, request }) => {
    const form = await request.formData();
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    const r = await saveEbirdLogin(locals.user!.id, form.get("ebird_username"), form.get("ebird_password"));
    // td-bc09b9: shown in the eBird account card, where the form is.
    return r.ok
      ? { ok: true as const, message: r.message, section: "login" as const }
      : fail(r.status, { error: r.error, section: "login" as const });
  },

  reveal_api_key: async ({ locals, request }) => {
    const stale = staleAccount(locals, await request.formData());
    if (stale) return stale;
    const userId = locals.user!.id;
    const key = await getEbirdApiKey(userId);
    if (!key) return fail(404, { error: "No API key saved." });
    return { ok: true as const, apiKey: key };
  },

  clear_api_key: async ({ locals, request }) => {
    const stale = staleAccount(locals, await request.formData());
    if (stale) return stale;
    const userId = locals.user!.id;
    await query(
      "UPDATE user_ebird SET api_key_enc = NULL, updated_at = NOW() WHERE user_id = $1",
      [userId],
    );
    return { ok: true as const, message: "eBird API key removed." };
  },

  clear_login: async ({ locals, request }) => {
    const stale = staleAccount(locals, await request.formData());
    if (stale) return stale;
    const userId = locals.user!.id;
    await query(
      `UPDATE user_ebird SET login_username_enc = NULL, login_password_enc = NULL,
			        life_list_status = NULL, life_list_error = NULL, updated_at = NOW()
			  WHERE user_id = $1`,
      [userId],
    );
    invalidateEbirdSession(userId);
    return { ok: true as const, message: "eBird account credentials removed." };
  },

  test_login: async ({ locals, request }) => {
    const stale = staleAccount(locals, await request.formData());
    if (stale) return stale;
    const userId = locals.user!.id;
    try {
      await testEbirdLogin(userId);
      return {
        ok: true as const,
        message: "eBird login works — credentials accepted.",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return fail(502, { error: `eBird login test failed: ${msg}` });
    }
  },

  save_home: async ({ locals, request }) => {
    const userId = locals.user!.id;
    const form = await request.formData();
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    const lat = Number(form.get("home_lat"));
    const lon = Number(form.get("home_lon"));
    const label = (form.get("home_label") ?? "").toString().trim() || null;
    const googlePlaceId =
      (form.get("home_google_place_id") ?? "").toString().trim() || null;
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      return fail(400, { error: "Pick a location on the map first." });
    }
    // A new home also forgets this account's remembered Home search
    // (td-9304cd, owner decision): Home then opens on the home just set. One
    // statement, so the two cannot disagree.
    await query(
      `WITH forget AS (DELETE FROM home_search WHERE user_id = $1)
       UPDATE users SET home_lat = $2, home_lon = $3, home_label = $4, home_google_place_id = $5 WHERE id = $1`,
      [userId, lat, lon, label, googlePlaceId],
    );
    return {
      ok: true as const,
      message: `Home location saved${label ? `: ${label}` : ""}.`,
    };
  },

  save_radius: async ({ locals, request }) => {
    const userId = locals.user!.id;
    const form = await request.formData();
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    const radius = validateNearMeRadiusKm(form.get("near_me_radius_km"));
    if (!radius.ok) return fail(400, { error: radius.error });

    await query("UPDATE users SET near_me_radius_km = $2 WHERE id = $1", [
      userId,
      radius.value,
    ]);
    return {
      ok: true as const,
      message: `Search radius saved: ${radius.value} km.`,
    };
  },

  /**
   * The life-list sync is a background JOB (Phase 3, td-eb9e1d): validate the
   * prerequisites here, enqueue, return immediately. The worker runs it with
   * the retry schedule; results land in the job history (/admin and the
   * Forecast data hub). The taxonomy sync moved to Admin → Taxonomy
   * (td-6093ae), where every sync is backed up and compared first.
   */
  sync_lifelist: async ({ locals, request }) => {
    const stale = staleAccount(locals, await request.formData());
    if (stale) return stale;
    const r = await queueLifeListSync(locals.user!.id);
    return r.ok ? { ok: true as const, message: r.message, queued: r.queued! } : fail(r.status, { error: r.error });
  },

  /**
   * Need-alert preferences (Web Push channel). Enabling requires at least
   * one enrolled device — checked here; the scan also skips users whose
   * devices have all been pruned.
   */
  save_alerts: async ({ locals, request }) => {
    const userId = locals.user!.id;
    const form = await request.formData();
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    const enabled = form.get("enabled") === "1";
    const radius = Number(form.get("radius_km"));
    const realert = Number(form.get("realert_days"));
    const interval = Number(form.get("scan_interval_min"));
    if (!Number.isInteger(radius) || radius < 1 || radius > 50) {
      return fail(400, { error: "Alert radius must be between 1 and 50 km." });
    }
    if (!Number.isInteger(realert) || realert < 1 || realert > 30) {
      return fail(400, { error: "Re-alert window must be between 1 and 30 days." });
    }
    if (!isScanIntervalMin(interval)) {
      return fail(400, {
        error: `Check interval must be one of: ${SCAN_INTERVAL_OPTIONS_MIN.map(scanIntervalLabel).join(", ")}.`,
      });
    }
    if (enabled) {
      const devices = await query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = $1`,
        [userId],
      );
      if (Number(devices.rows[0]?.n ?? 0) === 0) {
        return fail(400, {
          error: "Enable notifications on this device first (the button above).",
        });
      }
    }
    await query(
      `INSERT INTO user_alert_prefs (user_id, enabled, radius_km, realert_days, scan_interval_min, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         enabled = $2, radius_km = $3, realert_days = $4, scan_interval_min = $5, updated_at = NOW()`,
      [userId, enabled, radius, realert, interval],
    );
    return {
      ok: true as const,
      message: enabled
        ? `Need alerts saved and enabled — checked every ${scanIntervalLabel(interval)} in the background.`
        : "Need-alert settings saved (alerts off).",
    };
  },

  /**
   * Store this browser/device's push subscription (from
   * pushManager.subscribe().toJSON()). The endpoint is a capability — never
   * echoed back, never logged.
   */
  save_push_sub: async ({ locals, request }) => {
    const userId = locals.user!.id;
    const form = await request.formData();
    // The account that STARTED enrolling (before the permission prompt): a
    // switch meanwhile must not hand this device to whoever is signed in now.
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    let sub: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    try {
      sub = JSON.parse((form.get("subscription") ?? "").toString());
    } catch {
      return fail(400, { error: "Malformed push subscription." });
    }
    const endpoint = typeof sub.endpoint === "string" ? sub.endpoint : "";
    const p256dh = typeof sub.keys?.p256dh === "string" ? sub.keys.p256dh : "";
    const auth = typeof sub.keys?.auth === "string" ? sub.keys.auth : "";
    // Strict boundary (CODEX1): only real push-service origins, structural
    // URL checks, and key-shape bounds — an arbitrary https URL here would be
    // authenticated blind SSRF via the worker's sends.
    if (!validPushEndpoint(endpoint) || !validPushKeys(p256dh, auth)) {
      return fail(400, { error: "Malformed push subscription." });
    }
    // Display label from the browser's own UA ("iPhone · Safari") — cosmetic,
    // sanitized; NULL keeps the platform fallback.
    const label = sanitizeDeviceLabel(form.get("device_label"));
    // Re-homing an EXISTING endpoint to the current login is deliberate: the
    // subscription tuple is capability material the browser just proved it
    // holds; same browser switching accounts moves the device's alerts to
    // the account now using it. Re-enrolling also backfills the label on
    // pre-0019 rows (COALESCE keeps an existing label if the new one is null).
    await query(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, device_label)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE SET
         user_id = $2, p256dh = $3, auth = $4,
         device_label = COALESCE($5, push_subscriptions.device_label)`,
      [endpoint, userId, p256dh, auth, label],
    );
    return { ok: true as const, message: "This device is enrolled for notifications." };
  },

  /**
   * Unenroll one device by its hash key (the page never holds endpoints).
   * Scoped to the caller's own rows — you can only remove your own devices.
   */
  remove_push_sub: async ({ locals, request }) => {
    const userId = locals.user!.id;
    const form = await request.formData();
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    const key = (form.get("device_key") ?? "").toString();
    if (!/^[0-9a-f]{16}$/.test(key)) {
      return fail(400, { error: "Malformed device key." });
    }
    const subs = await query<{ endpoint: string }>(
      `SELECT endpoint FROM push_subscriptions WHERE user_id = $1`,
      [userId],
    );
    const match = subs.rows.find((r) => deviceKey(r.endpoint) === key);
    if (!match) {
      return fail(404, { error: "That device is no longer enrolled." });
    }
    // Ownership lives in the DELETE predicate itself, not just the SELECT
    // above — save_push_sub deliberately re-homes endpoints across accounts,
    // so an unscoped DELETE here is a TOCTOU that could remove another
    // account's subscription (CODEX1). Zero rows = it moved/vanished.
    const del = await query<{ endpoint: string }>(
      `DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2 RETURNING endpoint`,
      [match.endpoint, userId],
    );
    if (del.rows.length === 0) {
      return fail(404, { error: "That device is no longer enrolled." });
    }
    return { ok: true as const, message: "Device removed — it will no longer get alerts." };
  },

  /**
   * Synchronous test push to EVERY enrolled device — misconfiguration must
   * surface at setup time. Dead endpoints (404/410) are pruned on the spot.
   */
  test_push: async ({ locals, request }) => {
    const stale = staleAccount(locals, await request.formData());
    if (stale) return stale;
    const userId = locals.user!.id;
    const subs = await query<PushSubscriptionRow>(
      `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1`,
      [userId],
    );
    if (subs.rows.length === 0) {
      return fail(400, { error: "Enable notifications on this device first." });
    }
    let delivered = 0;
    let lastError: string | null = null;
    for (const sub of subs.rows) {
      try {
        await sendWebPush(sub, {
          title: "Need-alerts test",
          body: "Notifications are working. Rare birds you need will show up like this.",
          tag: "need-alerts-test",
        });
        delivered++;
      } catch (err) {
        if (err instanceof PushError && err.gone) {
          // Ownership in the predicate — same re-home race as remove_push_sub
          // (GROK): an unscoped prune could delete the endpoint's NEW owner.
          await query(
            `DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`,
            [sub.endpoint, userId],
          );
        } else {
          lastError = err instanceof PushError ? err.message : "push failed";
        }
      }
    }
    if (delivered === 0) {
      return fail(502, {
        error: `Test failed on every enrolled device${lastError ? ` (${lastError})` : ""} — try re-enabling notifications on this device.`,
      });
    }
    return {
      ok: true as const,
      message: `Test sent to ${delivered} device${delivered === 1 ? "" : "s"}. If nothing appeared: notifications must be allowed for the birds app, and Focus can silence them.`,
    };
  },


  import_csv: async ({ locals, request }) => {
    const form = await request.formData();
    const stale = staleAccount(locals, form);
    if (stale) return stale;
    const r = await importCsv(locals.user!.id, form.get("csv"));
    return r.ok ? { ok: true as const, message: r.message } : fail(r.status, { error: r.error });
  },

  // td-4acf1a: the eBird response cache is shared by every account, so only
  // an admin may empty it.
  flush_cache: async ({ locals }) => {
    if (locals.user!.role !== "admin")
      return fail(403, { error: "Only an admin can clear the shared eBird cache." });
    const r = await query<{ n: string }>(
      "WITH d AS (DELETE FROM ebird_cache RETURNING 1) SELECT COUNT(*) AS n FROM d",
    );
    return {
      ok: true as const,
      message: `Cleared ${Number(r.rows[0]?.n ?? 0)} cached eBird responses — next load fetches fresh.`,
    };
  },

  // td-4acf1a (CODEX1 code #6): the photo index is one shared cache, so only
  // an admin may rebuild it — a gallery URL alone isn't enough.
  sync_gallery: async ({ locals }) => {
    if (locals.user!.role !== "admin")
      return fail(403, { error: "Only an admin can sync the shared photo gallery." });
    if (!(await ownerGalleryUrl(locals.user!.id))) {
      return fail(403, {
        error: "No photo source is configured for your account.",
      });
    }
    try {
      const result = await syncGallery();
      return {
        ok: true as const,
        message: `Gallery synced: ${result.total} photos, ${result.matched} matched, ${result.unmatched} unmatched.`,
      };
    } catch (err) {
      return fail(502, {
        error: `Gallery sync failed: ${err instanceof Error ? err.message : err}`,
      });
    }
  },

  // --- Admin-only user management (provision family accounts) ---
  create_user: async ({ locals, request }) => {
    if (locals.user!.role !== "admin")
      return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const username = (form.get("new_username") ?? "")
      .toString()
      .trim()
      .toLowerCase();
    const displayName = (form.get("new_display_name") ?? "").toString().trim();
    const role = (form.get("new_role") ?? "user").toString();
    const password = (form.get("new_password") ?? "").toString();
    if (!username || !displayName || !password) {
      return fail(400, {
        error: "Username, display name, and password are required.",
      });
    }
    if (!/^[a-z0-9_]+$/.test(username)) {
      return fail(400, {
        error:
          "Username may use only lowercase letters, numbers, and underscores.",
      });
    }
    if (!["admin", "user", "viewer"].includes(role)) {
      return fail(400, { error: "Invalid role." });
    }
    if (password.length < 8) {
      return fail(400, { error: "Password must be at least 8 characters." });
    }
    // A viewer reads the explicitly chosen owner's data. Do not silently
    // default this security-sensitive relationship to the creating admin.
    let viewsUserId: number | null = null;
    if (role === "viewer") {
      const v = Number(form.get("views_user_id"));
      if (!Number.isInteger(v) || v <= 0) {
        return fail(400, { error: "Choose whose life list this viewer displays." });
      }
      const owner = await query(
        `SELECT 1 FROM users WHERE id = $1 AND role IN ('admin','user')`,
        [v],
      );
      if (!owner.rowCount) {
        return fail(400, { error: "Choose a valid owner account for this viewer." });
      }
      viewsUserId = v;
    }
    const exists = await query("SELECT 1 FROM users WHERE username = $1", [
      username,
    ]);
    if (exists.rowCount)
      return fail(409, { error: `Username "${username}" is already taken.` });
    const hash = await hashPassword(password);
    await query(
      `INSERT INTO users (username, display_name, password_hash, role, views_user_id, account_origin)
			 VALUES ($1, $2, $3, $4, $5, 'admin')`,
      [username, displayName, hash, role, viewsUserId],
    );
    return {
      ok: true as const,
      message: `Created ${role} account "${username}".`,
    };
  },

  set_viewer_owner: async ({ locals, request }) => {
    if (locals.user!.role !== "admin")
      return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const viewerId = Number(form.get("viewer_id"));
    const ownerId = Number(form.get("views_user_id"));
    if (
      !Number.isInteger(viewerId) || viewerId <= 0 ||
      !Number.isInteger(ownerId) || ownerId <= 0
    ) {
      return fail(400, { error: "Choose a viewer and an owner account." });
    }
    const updated = await query<{ display_name: string }>(
      `UPDATE users AS viewer
          SET views_user_id = $2
        WHERE viewer.id = $1
          AND viewer.role = 'viewer'
          AND EXISTS (
            SELECT 1 FROM users AS owner
             WHERE owner.id = $2 AND owner.role IN ('admin','user')
          )
      RETURNING viewer.display_name`,
      [viewerId, ownerId],
    );
    if (!updated.rowCount) {
      // One non-disclosing response covers a stale viewer, a viewer target,
      // and an unauthorized/invalid account id.
      return fail(400, { error: "That viewer-to-owner assignment is not available." });
    }
    return {
      ok: true as const,
      message: `${updated.rows[0].display_name}'s displayed life list was updated.`,
    };
  },

  delete_user: async ({ locals, request }) => {
    if (locals.user!.role !== "admin")
      return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const targetId = Number(form.get("user_id"));
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return fail(400, { error: "Pick an account to delete." });
    }
    const r = await deleteAccount(
      locals.user!.id,
      targetId,
      (form.get("confirm_username") ?? "").toString(),
    );
    if (!r.ok) return deleteRefusal(r);
    const cancelled = r.cancelledJobs
      ? ` ${r.cancelledJobs} queued ${r.cancelledJobs === 1 ? "job was" : "jobs were"} cancelled.`
      : "";
    return {
      ok: true as const,
      message: `Deleted ${r.displayName}'s account (@${r.username}).${cancelled}`,
    };
  },

  set_user_password: async ({ locals, request }) => {
    if (locals.user!.role !== "admin")
      return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const targetId = Number(form.get("user_id"));
    const password = (form.get("password") ?? "").toString();
    if (!Number.isInteger(targetId) || password.length < 8) {
      return fail(400, { error: "Pick a user and an 8+ character password." });
    }
    const hash = await hashPassword(password);
    // td-4acf1a: also cancels any open link and signs the account out everywhere.
    if (!(await setPasswordByAdmin(targetId, hash))) return fail(404, { error: "User not found." });
    return { ok: true as const, message: "Password updated. That account is signed out everywhere." };
  },

  // --- td-4acf1a: account links (admin) ---

  invite_user: async ({ locals, request }) => {
    if (locals.user!.role !== "admin") return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const username = (form.get("username") ?? "").toString().trim().toLowerCase();
    const displayName = (form.get("display_name") ?? "").toString().trim();
    const email = cleanEmail(form.get("email"));
    if (!USERNAME_RE.test(username))
      return fail(400, { error: "Username: 3–32 lowercase letters, numbers or underscores.", section: "invite" });
    if (!displayName || displayName.length > 60)
      return fail(400, { error: "Enter their name (up to 60 characters).", section: "invite" });
    if (!email.ok) return fail(400, { error: "That email address doesn't look right.", section: "invite" });
    try {
      const l = await inviteUser({ actorId: locals.user!.id, username, displayName, email: email.email });
      return {
        ok: true as const,
        message: `Invited ${displayName} (@${username}).`,
        linkDialog: {
          kind: "invite" as const,
          link: linkUrl("invite", l.token),
          expiresAt: l.expiresAt,
          username: l.username,
          displayName: l.displayName,
          email: l.email,
        },
      };
    } catch (err) {
      if (err instanceof AccountClash) return fail(409, { error: err.message, section: "invite" });
      throw err;
    }
  },

  issue_link: async ({ locals, request }) => {
    if (locals.user!.role !== "admin") return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const userId = Number(form.get("user_id"));
    if (!Number.isInteger(userId) || userId <= 0) return fail(400, { error: "Pick an account." });
    const r = await issueLink({ actorId: locals.user!.id, userId });
    if ("refused" in r) {
      return r.refused === "viewer"
        ? fail(400, { error: "Family viewer accounts don't get links; set their password by hand." })
        : fail(404, { error: "That account no longer exists." });
    }
    return {
      ok: true as const,
      message: r.purpose === "invite" ? `New invite link for ${r.displayName}.` : `Reset link for ${r.displayName}.`,
      linkDialog: {
        kind: r.purpose,
        link: linkUrl("invite", r.token),
        expiresAt: r.expiresAt,
        username: r.username,
        displayName: r.displayName,
        email: r.email,
      },
    };
  },

  cancel_link: async ({ locals, request }) => {
    if (locals.user!.role !== "admin") return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const userId = Number(form.get("user_id"));
    if (!Number.isInteger(userId) || userId <= 0) return fail(400, { error: "Pick an account." });
    const done = await cancelLink(userId);
    return { ok: true as const, message: done ? "Link cancelled." : "That account had no open link." };
  },

  create_group_link: async ({ locals, request }) => {
    if (locals.user!.role !== "admin") return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const label = (form.get("label") ?? "").toString().trim();
    const seats = Number((form.get("seats") ?? "").toString().trim());
    const days = Number((form.get("days") ?? "").toString().trim());
    if (!label || label.length > 60)
      return fail(400, { error: "Name the group (up to 60 characters).", section: "group" });
    if (!Number.isInteger(seats) || seats < 1 || seats > 200)
      return fail(400, { error: "How many people: a whole number from 1 to 200.", section: "group" });
    if (!Number.isInteger(days) || days < 1 || days > 90)
      return fail(400, { error: "Days open: a whole number from 1 to 90.", section: "group" });
    const g = await createSignupLink({ actorId: locals.user!.id, label, maxUses: seats, days });
    return {
      ok: true as const,
      message: `Group link for ${label} created.`,
      linkDialog: { kind: "group" as const, link: linkUrl("join", g.token), expiresAt: g.expiresAt, label: g.label, seats: g.maxUses },
    };
  },

  cancel_group_link: async ({ locals, request }) => {
    if (locals.user!.role !== "admin") return fail(403, { error: "Admins only." });
    const form = await request.formData();
    const id = Number(form.get("link_id"));
    const label = (form.get("label") ?? "").toString();
    if (!Number.isInteger(id) || id <= 0) return fail(400, { error: "Pick a link." });
    const done = await cancelSignupLink(id);
    return { ok: true as const, message: done ? `${label || "Group"} link cancelled.` : "That link was already cancelled." };
  },

  // --- td-4acf1a: Settings → Account (users and admins) ---

  change_password: async ({ locals, request, cookies, setHeaders }) => {
    if (!locals.user || locals.user.role === "viewer") return fail(403, { error: "Not available for this account." });
    const form = await request.formData();
    if (form.get("accountId") !== String(locals.user.id))
      return fail(409, { error: "Your account changed. Reload Settings before saving.", section: "password" });
    const current = (form.get("current_password") ?? "").toString();
    const next = (form.get("new_password") ?? "").toString();
    const confirm = (form.get("confirm_password") ?? "").toString();
    if (!current) return fail(400, { error: "Enter your current password.", section: "password" });
    // Typos are checked before the rate limit, so they cost no tries.
    const problem = passwordProblem(next, confirm);
    if (problem) return fail(400, { error: problem, section: "password" });
    const userId = locals.user.id;
    const presenting = cookies.get(SESSION_COOKIE_NAME) ?? "";
    const attempt = await guardedAttempt({
      buckets: [{ limit: PASSWORD_CHANGE_PER_USER, key: String(userId) }],
      slots: ARGON_SLOTS,
      waitMs: ARGON_WAIT_MS,
      work: async (): Promise<{ value: null | "same" | "unavailable" | { verified: string; hash: string }; charge: boolean }> => {
        const row = (await query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [userId])).rows[0];
        try {
          if (!row || !(await verifyPassword(row.password_hash, current))) return { value: null, charge: true };
          if (await verifyPassword(row.password_hash, next)) return { value: "same" as const, charge: false };
        } catch (err) { // stale-safe: a web request; only the verifier's own failure is mapped, the rest rethrown
          // The verifier failed, not the person (CODEX1 re-review #10).
          if (err instanceof PasswordCheckError) return { value: "unavailable" as const, charge: false };
          throw err;
        }
        return { value: { verified: row.password_hash, hash: await hashPassword(next) }, charge: false };
      },
    });
    if (attempt.kind === "limited") {
      setHeaders({ "retry-after": String(attempt.retryAfterSec) });
      return fail(429, { error: "Too many tries. Wait a few minutes and try again.", section: "password" });
    }
    if (attempt.kind === "busy") return fail(503, { error: "Busy, try again in a moment.", section: "password" });
    const v = attempt.value;
    if (v === "unavailable")
      return fail(503, { error: "Password change isn't working right now. Try again in a minute.", section: "password" });
    if (!v) return fail(400, { error: "Your current password isn't right.", section: "password" });
    if (v === "same") return fail(400, { error: "Choose a password different from your current one.", section: "password" });
    // One transaction: the account is locked, this browser's session must still
    // exist, the password must still be the one just checked (a concurrent
    // reset wins), every session goes and this browser gets a fresh one.
    const outcome = await withTransaction(async (c) => {
      await c.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);
      const live = await c.query("SELECT 1 FROM sessions WHERE id = $1 AND user_id = $2", [presenting, userId]);
      if (!live.rowCount) return "signed_out" as const;
      const upd = await c.query("UPDATE users SET password_hash = $2 WHERE id = $1 AND password_hash = $3", [
        userId,
        v.hash,
        v.verified,
      ]);
      if (upd.rowCount !== 1) return "moved" as const;
      await c.query(
        `UPDATE account_links SET revoked_at = clock_timestamp() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
        [userId],
      );
      await c.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
      return createSession(userId, c);
    });
    if (outcome === "signed_out") return fail(409, { error: "You've been signed out. Sign in again.", section: "password" });
    if (outcome === "moved")
      return fail(409, { error: "Your password was just changed somewhere else. Reload Settings.", section: "password" });
    cookies.set(SESSION_COOKIE_NAME, outcome, SESSION_COOKIE_OPTS);
    return {
      ok: true as const,
      section: "password",
      message: "Password changed. You're still signed in on this browser. Other browsers will need the new password.",
    };
  },

  save_email: async ({ locals, request }) => {
    if (!locals.user || locals.user.role === "viewer") return fail(403, { error: "Not available for this account." });
    const form = await request.formData();
    if (form.get("accountId") !== String(locals.user.id))
      return fail(409, { error: "Your account changed. Reload Settings before saving.", section: "email" });
    const email = cleanEmail(form.get("email"));
    if (!email.ok) return fail(400, { error: "That email address doesn't look right.", section: "email" });
    try {
      await query("UPDATE users SET email = $2 WHERE id = $1", [locals.user.id, email.email]);
    } catch (err) {
      if ((err as { code?: string }).code === "23505")
        return fail(409, { error: "That email is already used by another account.", section: "email" });
      throw err;
    }
    return { ok: true as const, section: "email", message: email.email ? "Email saved." : "Email cleared." };
  },

  delete_my_account: async ({ locals, request, cookies }) => {
    if (!locals.user) return fail(401, { error: "Sign in first." });
    const form = await request.formData();
    if (form.get("accountId") !== String(locals.user.id))
      return fail(409, { error: "Your account changed. Reload Settings. Nothing was deleted." });
    const r = await deleteOwnAccount(locals.user.id, (form.get("confirm_username") ?? "").toString());
    if (!r.ok) return deleteRefusal(r);
    cookies.delete(SESSION_COOKIE_NAME, { path: "/" });
    throw redirect(303, "/login");
  },
};
