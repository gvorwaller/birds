/**
 * eBird account (web login) integration — life-list sync without CSV friction.
 *
 * This uses eBird's *website* login (Cornell CAS at secure.birdcount.org),
 * which is an UNOFFICIAL interface: Cornell can change it at any time. Per
 * cs.md, every failure here must fail soft — callers keep the last synced
 * list and surface a "sync stale/error" state, never a hard app failure.
 *
 * Credentials are stored AES-GCM-encrypted (crypto.ts) and never logged.
 */
import { query } from '$lib/db';
import { classifyWebUrl, outcomeForStatus, recordEbirdTraffic } from '$server/ebird-traffic';
import { claimFencedQuery, isStaleClaim, withClaimTx } from '$server/job-claim';
import { resolveLiferLocations, type LiferLocResolution } from '$server/lifer-locations';
import { decryptSecret } from '$server/crypto';
import { buildMatcher } from '$server/species-match';

// eBird auth is a Spring-Security CAS form at secure.birds.cornell.edu (the
// old secure.birdcount.org host no longer resolves). The sign-in form carries
// an `execution` token + `_eventId=submit`; success redirects through the
// service URL with a ticket, which sets the ebird.org session cookie.
const CAS_BASE = 'https://secure.birds.cornell.edu/cassso/login';
const CAS_SERVICE = 'https://ebird.org/login/cas?portal=ebird';
const CAS_LOGIN_URL = `${CAS_BASE}?service=${encodeURIComponent(CAS_SERVICE)}&locale=en_US`;
const LIFELIST_CSV_URL = 'https://ebird.org/lifelist?r=world&time=life&fmt=csv';
const UA =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) birds.gaylon.photos personal life-list sync';

export class EbirdLoginError extends Error {
	/**
	 * True only when eBird's sign-in answered "wrong username or password"
	 * (td-bc09b9), as opposed to a sign-in flow the app no longer recognizes.
	 * Saving credentials refuses a rejected pair; anything else is not the
	 * person's fault and is saved for the sync to retry.
	 */
	readonly rejected: boolean;
	/** eBird's own wording for the rejection, when its page had one. */
	readonly ebirdSays: string | null;
	constructor(message: string, opts: { rejected?: boolean; ebirdSays?: string | null } = {}) {
		super(message);
		this.name = 'EbirdLoginError';
		this.rejected = opts.rejected ?? false;
		this.ebirdSays = opts.ebirdSays ?? null;
	}
}

/**
 * The message eBird's sign-in page shows in its alert, e.g. "That username /
 * password does not match our records." (td-bc09b9). Null when there is none.
 */
export function ebirdLoginAlert(html: string): string | null {
	const m = html.match(/role=["']alert["'][^>]*>[\s\S]*?<(?:strong|p)\b[^>]*>\s*([^<]{3,200}?)\s*</i);
	return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

/** The sync's error when eBird refuses the saved pair: what happened and where to fix it. */
export function rejectedLoginMessage(ebirdSays: string | null): string {
	return (
		"eBird did not accept the saved username and password" +
		(ebirdSays ? ` (eBird says: “${ebirdSays}”)` : '') +
		'. Check them by signing in at ebird.org, then save them again in Settings → eBird account.'
	);
}

interface StoredCookie {
	name: string;
	value: string;
	domain: string;
	hostOnly: boolean;
	path: string;
	secure: boolean;
}

function pathMatches(reqPath: string, cookiePath: string): boolean {
	if (reqPath === cookiePath) return true;
	if (reqPath.startsWith(cookiePath)) {
		return cookiePath.endsWith('/') || reqPath[cookiePath.length] === '/';
	}
	return false;
}

/**
 * Domain/path/secure-aware cookie jar (td-2fbfc1, CODEX1 #2 + CC1 pin B).
 * On absorb: validates Domain against the response origin — a foreign
 * redirect cannot plant cookies for another domain. On send: only cookies
 * matching the request URL's domain/path/secure are included.
 */
export class CookieJar {
	private cookies: StoredCookie[] = [];

	absorb(res: Response, requestUrl: string): void {
		const origin = new URL(requestUrl);
		const originHost = origin.hostname.toLowerCase();

		for (const sc of res.headers.getSetCookie()) {
			const parts = sc.split(';').map((p) => p.trim());
			if (!parts[0]) continue;
			const eq = parts[0].indexOf('=');
			if (eq <= 0) continue;
			const name = parts[0].slice(0, eq).trim();
			const value = parts[0].slice(eq + 1).trim();

			let domain = originHost;
			let hostOnly = true;
			let path = '/';
			let secure = false;

			for (let i = 1; i < parts.length; i++) {
				const aeq = parts[i].indexOf('=');
				const aname = (aeq > 0 ? parts[i].slice(0, aeq) : parts[i]).trim().toLowerCase();
				const aval = aeq > 0 ? parts[i].slice(aeq + 1).trim() : '';
				if (aname === 'domain') {
					const d = aval.replace(/^\./, '').toLowerCase();
					// Reject public suffixes (bare TLDs like "org", "com") — they
					// must contain a dot to be a valid domain scope (GROK review).
					if (d && d.includes('.') && (d === originHost || originHost.endsWith('.' + d))) {
						domain = d;
						hostOnly = false;
					}
				} else if (aname === 'path') {
					path = aval || '/';
				} else if (aname === 'secure') {
					secure = true;
				}
			}

			if (value === '' || value.toLowerCase() === 'deleted') {
				this.cookies = this.cookies.filter(
					(c) => !(c.name === name && c.domain === domain)
				);
				continue;
			}
			this.cookies = this.cookies.filter(
				(c) => !(c.name === name && c.domain === domain && c.path === path)
			);
			this.cookies.push({ name, value, domain, hostOnly, path, secure });
		}
	}

	headerFor(requestUrl: string): string {
		const u = new URL(requestUrl);
		const host = u.hostname.toLowerCase();
		const reqPath = u.pathname;
		const isSecure = u.protocol === 'https:';
		return this.cookies
			.filter((c) => {
				if (c.secure && !isSecure) return false;
				if (c.hostOnly) {
					if (c.domain !== host) return false;
				} else {
					if (host !== c.domain && !host.endsWith('.' + c.domain)) return false;
				}
				return pathMatches(reqPath, c.path);
			})
			.map((c) => `${c.name}=${c.value}`)
			.join('; ');
	}
}

/**
 * Every eBird web request is time-bounded. Without this, one crawling
 * response held a forecast batch (and its single-flight lease) for 5+
 * minutes on prod (2026-08-14) — a slow response must become a fast,
 * retryable failure instead.
 */
const EBIRD_FETCH_TIMEOUT_MS = 30_000;

async function fetchWithJar(
	url: string,
	jar: CookieJar,
	init?: RequestInit,
	timeout?: number,
	signal?: AbortSignal
): Promise<Response> {
	const t = timeout ?? EBIRD_FETCH_TIMEOUT_MS;
	// eBird traffic metric (td-009031): every eBird web request and sign-in
	// hop passes here. A redirect or an HTTP error is counted now; a 2xx page
	// is counted once, when its body is read (readCountedText: success with
	// size and total time, or a network error if the body breaks off) or
	// knowingly left unread (discardCounted).
	const endpoint = classifyWebUrl(url);
	const started = performance.now();
	let res: Response;
	try {
		res = await fetch(url, {
			...init,
			redirect: 'manual',
			signal: signal ? AbortSignal.any([AbortSignal.timeout(t), signal]) : AbortSignal.timeout(t),
			headers: { ...(init?.headers ?? {}), Cookie: jar.headerFor(url), 'User-Agent': UA }
		});
	} catch (err) { // stale-safe: counts the failed request, then rethrows it unchanged
		recordEbirdTraffic(endpoint, 'network_error', performance.now() - started);
		throw err;
	}
	if (res.status >= 200 && res.status < 300) unreadBodies.set(res, { endpoint, started });
	else recordEbirdTraffic(endpoint, outcomeForStatus(res.status), performance.now() - started);
	jar.absorb(res, url);
	return res;
}

/** 2xx web responses whose count waits for their body (td-009031). */
const unreadBodies = new WeakMap<Response, { endpoint: string; started: number }>();

/** Read an eBird web page's body, counting the request once: its size and
 * the time through the last byte, or a network error if the body breaks off. */
async function readCountedText(res: Response): Promise<string> {
	const pending = unreadBodies.get(res);
	unreadBodies.delete(res);
	let body: string;
	try {
		body = await res.text();
	} catch (err) { // stale-safe: counts the failed read, then rethrows it unchanged
		if (pending) recordEbirdTraffic(pending.endpoint, 'network_error', performance.now() - pending.started);
		throw err;
	}
	if (pending) {
		recordEbirdTraffic(pending.endpoint, 'ok', performance.now() - pending.started, Buffer.byteLength(body));
	}
	return body;
}

/** Count a 2xx web response the caller leaves unread (a sign-in landing page,
 * a session that bounced to /home or the login page). */
function discardCounted(res: Response): void {
	const pending = unreadBodies.get(res);
	if (!pending) return;
	unreadBodies.delete(res);
	recordEbirdTraffic(pending.endpoint, 'ok', performance.now() - pending.started);
}

/** Tests only (td-009031): the counted web request and body read. */
export { fetchWithJar as __fetchWithJarForTests, readCountedText as __readCountedTextForTests };

/** Follow redirects manually (fetch's auto-follow drops Set-Cookie state we need). */
async function followRedirects(
	start: Response,
	jar: CookieJar,
	maxHops = 8,
	timeout?: number,
	signal?: AbortSignal
): Promise<Response> {
	let res = start;
	let hops = 0;
	while (res.status >= 300 && res.status < 400 && hops < maxHops) {
		const loc = res.headers.get('location');
		if (!loc) break;
		const next = new URL(loc, res.url).toString();
		res = await fetchWithJar(next, jar, undefined, timeout, signal);
		hops++;
	}
	return res;
}

function extractInput(html: string, name: string): string | null {
	// CAS hidden fields (execution, service, locale). Attribute order varies.
	const re = new RegExp(
		`<input[^>]*name=["']${name}["'][^>]*value=["']([^"']*)["']|<input[^>]*value=["']([^"']*)["'][^>]*name=["']${name}["']`,
		'i'
	);
	const m = html.match(re);
	return m ? (m[1] ?? m[2] ?? null) : null;
}

/** Authenticate against Cornell CAS; returns a jar holding ebird.org session cookies. */
async function casLogin(username: string, password: string): Promise<CookieJar> {
	const jar = new CookieJar();

	let formRes: Response;
	try {
		formRes = await followRedirects(await fetchWithJar(CAS_LOGIN_URL, jar), jar);
	} catch (err) { // stale-safe: wraps the CAS transport error; no fenced call inside
		// Reachability (DNS/timeout/reset) is an UPSTREAM problem, never a
		// credential one — classifying it as EbirdLoginError made a Cornell
		// outage fail sync/frequency jobs terminally on attempt 1 instead of
		// retrying (CODEX1 Phase-3 #1).
		throw new EbirdUpstreamError(
			`Could not reach the eBird sign-in page: ${err instanceof Error ? err.message : err}`,
			0
		);
	}
	if (formRes.status >= 500 || formRes.status === 429) {
		// A 5xx/429 maintenance or throttle page has no login form — upstream.
		throw new EbirdUpstreamError(
			`eBird sign-in page returned HTTP ${formRes.status}.`,
			formRes.status
		);
	}
	const formHtml = await readCountedText(formRes);
	const execution = extractInput(formHtml, 'execution');
	if (!execution) {
		throw new EbirdLoginError(
			'eBird sign-in page did not contain the expected form (no execution token) — Cornell may have changed the login flow.'
		);
	}
	const service = extractInput(formHtml, 'service') ?? CAS_SERVICE;
	const locale = extractInput(formHtml, 'locale') ?? 'en_US';

	const body = new URLSearchParams({
		username,
		password,
		execution,
		_eventId: 'submit',
		service,
		locale
	});

	// The browser posts action="login" relative to the page → CAS_BASE (no query).
	// EVERY CAS network leg wraps reachability failures as upstream (CODEX1
	// Phase-3 re-review): a raw fetch TypeError here would classify as a
	// permanent per-unit failure in the frequency path instead of retrying.
	let loginRes: Response;
	try {
		loginRes = await fetchWithJar(CAS_BASE, jar, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: body.toString()
		});
	} catch (err) { // stale-safe: wraps the CAS transport error; no fenced call inside
		throw new EbirdUpstreamError(
			`Could not reach the eBird login endpoint: ${err instanceof Error ? err.message : err}`,
			0
		);
	}

	// Success is a 3xx redirect to the service URL with a ticket. A 200/401 here
	// means the form came back — almost always bad credentials.
	if (loginRes.status >= 300 && loginRes.status < 400) {
		try {
			discardCounted(await followRedirects(loginRes, jar));
		} catch (err) { // stale-safe: wraps the CAS transport error; no fenced call inside
			throw new EbirdUpstreamError(
				`Could not complete the eBird sign-in redirect: ${err instanceof Error ? err.message : err}`,
				0
			);
		}
		return jar;
	}
	if (loginRes.status === 200 || loginRes.status === 401) {
		const html = await readCountedText(loginRes);
		if (/invalid|incorrect|does not match|name=["']password["']/i.test(html)) {
			const ebirdSays = ebirdLoginAlert(html);
			throw new EbirdLoginError(rejectedLoginMessage(ebirdSays), { rejected: true, ebirdSays });
		}
	}
	if (loginRes.status >= 500 || loginRes.status === 429) {
		throw new EbirdUpstreamError(
			`eBird login endpoint returned HTTP ${loginRes.status}.`,
			loginRes.status
		);
	}
	throw new EbirdLoginError(`Unexpected eBird login response (HTTP ${loginRes.status}).`);
}

/**
 * Check a username and password with eBird's sign-in before they are saved
 * (td-bc09b9). Throws EbirdLoginError (rejected: true when eBird said no) or
 * EbirdUpstreamError; resolves when eBird signed in.
 */
export async function verifyEbirdCredentials(username: string, password: string): Promise<void> {
	await casLogin(username, password);
}

/** Verify saved credentials authenticate, without importing anything. */
export async function testEbirdLogin(userId: number): Promise<void> {
	const creds = await query<{ login_username_enc: string | null; login_password_enc: string | null }>(
		'SELECT login_username_enc, login_password_enc FROM user_ebird WHERE user_id = $1',
		[userId]
	);
	const row = creds.rows[0];
	if (!row?.login_username_enc || !row.login_password_enc) {
		throw new EbirdLoginError('No eBird account credentials saved — add them first.');
	}
	await casLogin(decryptSecret(row.login_username_enc), decryptSecret(row.login_password_enc));
}

// ---------------------------------------------------------------------------
// Authenticated ebird.org fetch service (used by barchart.ts). The cookie jar
// and CAS internals stay module-private on purpose — callers get exactly one
// narrow capability: "GET this ebird.org URL as the user's logged-in session."
// ---------------------------------------------------------------------------

const SESSION_MEMO_MS = 15 * 60_000;
const sessionMemo = new Map<number, { jar: CookieJar; at: number }>();
// Single-flight: concurrent callers share one CAS login instead of stacking them.
const sessionInFlight = new Map<number, Promise<CookieJar>>();
// Bumped by invalidateEbirdSession: a login that started before an
// invalidation (credentials cleared or changed, account deleted) must not
// install its jar afterwards (td-12bd33, CODEX1).
const sessionGeneration = new Map<number, number>();

/** Drop expired jars, so a session nobody asks for again does not linger. */
function sweepExpiredSessions(now = Date.now()): void {
	for (const [userId, memo] of sessionMemo) {
		if (now - memo.at >= SESSION_MEMO_MS) sessionMemo.delete(userId);
	}
}
// Each process (web and worker) keeps its own memo; the sweep bounds how long
// an unused jar stays in either. unref: never keeps a process alive.
setInterval(sweepExpiredSessions, SESSION_MEMO_MS).unref?.();

const AUTH_FETCH_ALLOWED_HOSTS = new Set(['ebird.org', 'www.ebird.org']);

async function loginFromStoredCreds(userId: number): Promise<CookieJar> {
	const creds = await query<{ login_username_enc: string | null; login_password_enc: string | null }>(
		'SELECT login_username_enc, login_password_enc FROM user_ebird WHERE user_id = $1',
		[userId]
	);
	const row = creds.rows[0];
	if (!row?.login_username_enc || !row.login_password_enc) {
		throw new EbirdLoginError('No eBird account credentials saved — add them in Settings.');
	}
	return casLogin(decryptSecret(row.login_username_enc), decryptSecret(row.login_password_enc));
}

function getSession(userId: number, forceFresh = false): Promise<CookieJar> {
	if (!forceFresh) {
		const memo = sessionMemo.get(userId);
		if (memo && Date.now() - memo.at < SESSION_MEMO_MS) return Promise.resolve(memo.jar);
		if (memo) sessionMemo.delete(userId);
		const inFlight = sessionInFlight.get(userId);
		if (inFlight) return inFlight;
	}
	const generation = sessionGeneration.get(userId) ?? 0;
	const p = loginFromStoredCreds(userId)
		.then((jar) => {
			if ((sessionGeneration.get(userId) ?? 0) === generation) {
				sessionMemo.set(userId, { jar, at: Date.now() });
			}
			return jar;
		})
		.finally(() => {
			if (sessionInFlight.get(userId) === p) sessionInFlight.delete(userId);
		});
	sessionInFlight.set(userId, p);
	return p;
}

/**
 * Drop the memoized session, and stop a login already under way from
 * installing one. Call on auth failure, when credentials change, and when the
 * account is deleted.
 */
export function invalidateEbirdSession(userId: number): void {
	sessionMemo.delete(userId);
	sessionInFlight.delete(userId);
	sessionGeneration.set(userId, (sessionGeneration.get(userId) ?? 0) + 1);
}

/**
 * eBird answered on the right host but with an HTTP failure (429, 5xx, …).
 * NOT an authentication problem — callers must not blame credentials or
 * trigger a re-login for these (CODEX8 #3).
 */
export class EbirdUpstreamError extends Error {
	constructor(
		message: string,
		public status: number
	) {
		super(message);
		this.name = 'EbirdUpstreamError';
	}
}

/**
 * Fetch an ebird.org URL as the user's logged-in web session and return the
 * body text. Detects the session landing on the CAS login page (redirect off
 * the ebird.org host), evicts the memoized session, and retries with a fresh
 * login exactly once before failing with EbirdLoginError. An HTTP failure on
 * the requested host throws EbirdUpstreamError immediately — no re-login, no
 * credential blame.
 *
 * `timeout` replaces the 30-second limit for each request (td-534b33: the
 * largest hotspots' bar charts take longer). `signal` lets the caller cut a
 * request off (the worker's drain); that abort is rethrown as it is, never
 * reported as eBird being slow.
 */
export async function fetchAuthenticatedEbird(
	userId: number,
	url: string,
	opts?: { timeout?: number; signal?: AbortSignal }
): Promise<string> {
	const target = new URL(url);
	if (!AUTH_FETCH_ALLOWED_HOSTS.has(target.host)) {
		throw new Error(`fetchAuthenticatedEbird refuses non-eBird host: ${target.host}`);
	}
	const t = opts?.timeout;
	const signal = opts?.signal;

	const doFetch = async (jar: CookieJar): Promise<Response> => {
		try {
			return await followRedirects(await fetchWithJar(url, jar, undefined, t, signal), jar, 8, t, signal);
		} catch (err) { // stale-safe: maps a timeout, rethrows everything else
			if (signal?.aborted) throw err;
			if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
				const seconds = Math.round((t ?? EBIRD_FETCH_TIMEOUT_MS) / 1000);
				throw new EbirdUpstreamError(`eBird did not respond within ${seconds} seconds.`, 504);
			}
			throw err;
		}
	};

	const attempt = async (jar: CookieJar): Promise<string | null> => {
		let res = await doFetch(jar);
		if (new URL(res.url).host !== target.host) {
			discardCounted(res);
			return null;
		}
		// CAS gateway bounce: the redirect chain refreshed the session but
		// landed on a different page (typically /home). The JAR now holds a
		// valid EBIRD_SESSIONID — retry the original URL once.
		if (res.ok && new URL(res.url).pathname !== target.pathname) {
			discardCounted(res);
			res = await doFetch(jar);
			if (new URL(res.url).host !== target.host || new URL(res.url).pathname !== target.pathname) {
				discardCounted(res);
				return null;
			}
		}
		if (!res.ok) {
			throw new EbirdUpstreamError(
				`eBird returned HTTP ${res.status} for this request${res.status === 429 ? ' (rate limited) — try again later' : ''}.`,
				res.status
			);
		}
		return readCountedText(res);
	};

	let body = await attempt(await getSession(userId));
	if (body == null) {
		invalidateEbirdSession(userId);
		body = await attempt(await getSession(userId, true));
	}
	if (body == null) {
		throw new EbirdLoginError(
			'eBird session could not authenticate this request — check the saved eBird login in Settings.'
		);
	}
	return body;
}

export interface LifeListRow {
	comName: string;
	sciName: string | null;
	firstSeen: string | null;
	/** 1 = NEWEST lifer (the export is reverse-chronological). */
	csvRowNum: number | null;
	taxonOrder: string | null;
	category: string | null;
	obsCount: number | null;
	locationName: string | null;
	locId: string | null;
	/** eBird S/P value: "US-FL", "MX-ROO", or a bare country code. */
	regionCode: string | null;
	subId: string | null;
	exotic: string | null;
	countable: boolean | null;
}

interface ParsedLifeList {
	rows: LifeListRow[];
}

const MONTH_NUM: Record<string, number> = {
	jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
	jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};

/**
 * eBird dates are CALENDAR dates ("19 Aug 2026" in the live export; ISO in
 * older fixtures). Parse without Date#toISOString — the UTC round-trip
 * shifts a day on negative-offset machines, and these dates now drive a
 * timeline (GROK pin 3). Unrecognized formats fall back to Date parsing
 * read back via LOCAL calendar fields.
 */
export function parseEbirdDate(raw: string): string | null {
	const s = raw.trim();
	if (!s) return null;
	let m = /^(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})$/.exec(s);
	if (m) {
		const mon = MONTH_NUM[m[2].toLowerCase()];
		if (mon) return `${m[3]}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
	}
	m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
	if (m) return `${m[1]}-${m[2]}-${m[3]}`;
	const d = new Date(s);
	if (Number.isNaN(d.getTime())) return null;
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Tolerant CSV line splitter (handles quoted fields with commas). */
function splitCsvLine(line: string): string[] {
	const out: string[] = [];
	let cur = '';
	let inQ = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (inQ) {
			if (c === '"' && line[i + 1] === '"') {
				cur += '"';
				i++;
			} else if (c === '"') inQ = false;
			else cur += c;
		} else if (c === '"') inQ = true;
		else if (c === ',') {
			out.push(cur);
			cur = '';
		} else cur += c;
	}
	out.push(cur);
	return out;
}

/**
 * Parse an eBird life-list CSV (download or web export). Tolerates both the
 * "Species" column style ("Common Name - Scientific Name" or just common
 * name) and separate Common/Scientific columns, plus a Date-ish column.
 */
export function parseLifeListCsv(csv: string): ParsedLifeList {
	const lines = csv.split(/\r?\n/).filter((l) => l.trim() !== '');
	if (lines.length < 2) return { rows: [] };

	const header = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
	const col = (...names: string[]) => {
		for (const n of names) {
			const i = header.indexOf(n);
			if (i >= 0) return i;
		}
		return -1;
	};

	const iSpecies = col('species', 'common name', 'comname');
	const iSci = col('scientific name', 'sciname');
	const iDate = col('date', 'first seen', 'firstseen');
	if (iSpecies < 0) {
		throw new Error(`Life-list CSV missing a Species column (saw: ${header.join(', ')})`);
	}
	// Detail columns from the live 13-column export (td-b5986c; header
	// verified 2026-08-19). Every one optional — legacy minimal exports
	// still parse.
	const iRowNum = col('row #', 'row');
	const iTaxonOrder = col('taxon order');
	const iCategory = col('category');
	const iCount = col('count');
	const iLocation = col('location');
	const iRegion = col('s/p', 'state/province', 'region');
	const iLocId = col('locid', 'loc id');
	const iSubId = col('subid', 'sub id');
	const iExotic = col('exotic');
	const iCountable = col('countable');

	const cell = (f: string[], i: number) => (i >= 0 ? (f[i] ?? '').trim() || null : null);
	const intCell = (f: string[], i: number) => {
		const v = cell(f, i);
		if (v == null || !/^\d+$/.test(v)) return null; // eBird counts can be "X"
		return Number(v);
	};

	const rows: ParsedLifeList['rows'] = [];
	for (let i = 1; i < lines.length; i++) {
		const f = splitCsvLine(lines[i]);
		const raw = (f[iSpecies] ?? '').trim();
		if (!raw) continue;
		let comName = raw;
		let sciName = iSci >= 0 ? (f[iSci] ?? '').trim() || null : null;
		// "Common Name - Scientific Name" combined style
		const dash = raw.indexOf(' - ');
		if (!sciName && dash > 0) {
			comName = raw.slice(0, dash).trim();
			sciName = raw.slice(dash + 3).trim() || null;
		}
		const dateRaw = iDate >= 0 ? (f[iDate] ?? '').trim() : '';
		const firstSeen = dateRaw ? parseEbirdDate(dateRaw) : null;
		const countableRaw = cell(f, iCountable);
		rows.push({
			comName,
			sciName,
			firstSeen,
			csvRowNum: intCell(f, iRowNum),
			taxonOrder: cell(f, iTaxonOrder),
			category: cell(f, iCategory),
			obsCount: intCell(f, iCount),
			locationName: cell(f, iLocation),
			locId: cell(f, iLocId),
			regionCode: cell(f, iRegion),
			subId: cell(f, iSubId),
			exotic: cell(f, iExotic),
			countable: countableRaw == null ? null : countableRaw === '1'
		});
	}
	return { rows };
}

export interface SyncResult {
	total: number;
	matched: number;
	unmatched: string[];
	/**
	 * td-b52a90: species codes from earlier syncs/imports that this import did
	 * not match but KEPT, because a species-level name failed to match (the
	 * taxonomy cache is behind eBird's, e.g. a split). Empty on a clean import.
	 */
	retained: string[];
	/** Display names for `retained` (taxonomy common name, else the code). */
	retainedNames: string[];
	/** The species-level names that failed to match (the reason for `retained`). */
	unmatchedSpecies: string[];
	/** Present after a credentialed sync: the loc-resolution pass summary. */
	locs?: LiferLocResolution;
}

/** eBird categories the matcher never matches (it matches category 'species' only). */
const NON_SPECIES_CATEGORIES = new Set(['issf', 'form', 'spuh', 'slash', 'hybrid', 'intergrade', 'domestic']);

/**
 * Could this row be a species-level taxon? The live export carries eBird's
 * Category; a legacy CSV without it falls back to eBird's naming conventions
 * for spuhs ("duck sp."), slashes ("Greater/Lesser Scaup") and hybrids
 * ("Mallard x Mottled Duck (hybrid)"). Every prod sync leaves a few of those
 * unmatched forever (2026-10-09), so only a species-level miss means drift.
 */
export function mayBeSpeciesLevel(row: Pick<LifeListRow, 'comName' | 'category'>): boolean {
	if (row.category) return !NON_SPECIES_CATEGORIES.has(row.category.trim().toLowerCase());
	return !/ sp\.| x |\/|\((hybrid|domestic type)\)/i.test(row.comName);
}

/**
 * Replace the user's synced seen_species rows from parsed life-list rows.
 * Manual rows (source='manual') are preserved.
 *
 * td-b52a90: when a species-level name fails to match, the taxonomy cache is
 * behind eBird's (a split or rename not yet synced), so this import cannot
 * account for the whole list. Earlier synced rows it did not match are then
 * KEPT and reported (`retained`) instead of deleted; a later import against a
 * synced taxonomy prunes them normally. Splits are never guessed onto a
 * daughter species.
 */
export async function importLifeList(
	userId: number,
	parsed: ParsedLifeList,
	source: 'ebird_sync' | 'csv_import'
): Promise<SyncResult> {
	const matcher = await buildMatcher();
	if (matcher.taxonomySize === 0) {
		throw new Error('The taxonomy is empty: an admin needs to run the taxonomy refresh first (Admin → Taxonomy).');
	}

	const seen = new Map<string, LifeListRow>(); // code → CSV row (details ride along)
	const unmatched: string[] = [];
	const unmatchedSpecies: string[] = [];
	for (const row of parsed.rows) {
		const m = matcher.match(row.comName, row.sciName);
		if (m) {
			const prev = seen.get(m.code);
			if (!prev || (row.firstSeen && !prev.firstSeen)) {
				seen.set(m.code, row);
			}
		} else {
			unmatched.push(row.comName);
			if (mayBeSpeciesLevel(row)) unmatchedSpecies.push(row.comName);
		}
	}

	let retained: string[] = [];
	let retainedNames: string[] = [];
	await withClaimTx(async (client) => {
		if (unmatchedSpecies.length > 0) {
			// Incomplete import: replace only the rows it matched; keep the rest.
			const kept = (
				await client.query<{ species_code: string; name: string }>(
					`SELECT s.species_code, COALESCE(t.com_name, s.species_code) AS name
					   FROM seen_species s
					   LEFT JOIN taxonomy_cache t ON t.species_code = s.species_code
					  WHERE s.user_id = $1 AND s.source IN ('ebird_sync', 'csv_import')
					    AND NOT (s.species_code = ANY($2::text[]))
					  ORDER BY name, s.species_code`,
					[userId, [...seen.keys()]]
				)
			).rows;
			retained = kept.map((r) => r.species_code);
			retainedNames = kept.map((r) => r.name);
			await client.query(
				`DELETE FROM seen_species
				  WHERE user_id = $1 AND source IN ('ebird_sync', 'csv_import')
				    AND species_code = ANY($2::text[])`,
				[userId, [...seen.keys()]]
			);
		} else {
			await client.query(
				`DELETE FROM seen_species WHERE user_id = $1 AND source IN ('ebird_sync', 'csv_import')`,
				[userId]
			);
		}
		const entries = [...seen.entries()];
		const COLS = 14;
		const BATCH = 400; // 14 params/row; stay well under the 65535 cap
		for (let i = 0; i < entries.length; i += BATCH) {
			const slice = entries.slice(i, i + BATCH);
			const values: string[] = [];
			const params: unknown[] = [];
			slice.forEach(([code, r], j) => {
				const o = j * COLS;
				values.push(`(${Array.from({ length: COLS }, (_, k) => `$${o + k + 1}`).join(', ')})`);
				params.push(
					userId, code, source, r.firstSeen,
					r.csvRowNum, r.taxonOrder, r.category, r.obsCount,
					r.locationName, r.locId, r.regionCode, r.subId,
					r.exotic, r.countable
				);
			});
			// A conflict here can only be a MANUAL row (sync/import rows were
			// just deleted): fill the detail columns so the lifer appears on
			// the map, but keep source='manual' and its earlier first_seen
			// (GROK pin 3 — the old UPDATE source clobbered manual).
			await client.query(
				`INSERT INTO seen_species
				   (user_id, species_code, source, first_seen,
				    csv_row_num, taxon_order, category, obs_count,
				    location_name, loc_id, region_code, sub_id, exotic, countable)
				 VALUES ${values.join(',')}
				 ON CONFLICT (user_id, species_code) DO UPDATE SET
				   first_seen = COALESCE(seen_species.first_seen, EXCLUDED.first_seen),
				   csv_row_num = EXCLUDED.csv_row_num,
				   taxon_order = EXCLUDED.taxon_order,
				   category = EXCLUDED.category,
				   obs_count = EXCLUDED.obs_count,
				   location_name = EXCLUDED.location_name,
				   loc_id = EXCLUDED.loc_id,
				   region_code = EXCLUDED.region_code,
				   sub_id = EXCLUDED.sub_id,
				   exotic = EXCLUDED.exotic,
				   countable = EXCLUDED.countable`,
				params
			);
		}
		// Durable owner-facing state for BOTH sources (CODEX1: a CSV import's
		// incompleteness must survive the action response). A user without a
		// user_ebird row has no status to show; the action message still says it.
		const note = partialImportNote({ unmatchedSpecies, retainedNames });
		await client.query(
			`UPDATE user_ebird SET life_list_status = $2, life_list_error = $3 WHERE user_id = $1`,
			[userId, note ? 'partial' : 'ok', note]
		);
	});

	return { total: parsed.rows.length, matched: seen.size, unmatched, retained, retainedNames, unmatchedSpecies };
}

/**
 * td-b52a90: the owner-facing explanation when an import could not match a
 * species-level name (stored as life_list_error under status 'partial'), or
 * null for a clean import.
 */
export function partialImportNote(r: Pick<SyncResult, 'unmatchedSpecies' | 'retainedNames'>): string | null {
	if (r.unmatchedSpecies.length === 0) return null;
	const list = (names: string[]) => names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '');
	const n = r.unmatchedSpecies.length;
	const kept = r.retainedNames.length
		? ` Kept from your earlier list so nothing is lost: ${list(r.retainedNames)} (${r.retainedNames.length}). ` +
			`These may include a bird you've since removed on eBird; they clear on the next complete sync.`
		: '';
	return (
		`${n} species from eBird didn't match this app's species list (${list(r.unmatchedSpecies)}).${kept} ` +
		`eBird has probably updated its taxonomy: an admin refreshes it in Admin → Taxonomy, then sync your life list again. ` +
		`If the same names keep appearing, tell the admin.`
	);
}

export interface LifeListOrphans {
	/** seen_species rows whose code is not in taxonomy_cache (retired by eBird). */
	rows: number;
	users: number;
	sample: string[];
}

/**
 * td-b52a90 audit, run before and after a taxonomy sync: life-list codes the
 * current taxonomy no longer has. /life still shows them (LEFT JOIN), but a
 * retired code means eBird split, lumped or renamed that species.
 */
export async function lifeListOrphans(): Promise<LifeListOrphans> {
	const r = await query<{ rows: string; users: string; sample: string[] | null }>(
		`SELECT count(*)::text AS rows, count(DISTINCT s.user_id)::text AS users,
		        (array_agg(DISTINCT s.species_code ORDER BY s.species_code))[1:10] AS sample
		   FROM seen_species s
		  WHERE NOT EXISTS (SELECT 1 FROM taxonomy_cache t WHERE t.species_code = s.species_code)`
	);
	const row = r.rows[0];
	return { rows: Number(row.rows), users: Number(row.users), sample: row.sample ?? [] };
}

const RESOLVE_BUDGET_MS = 4 * 60_000;

/** Full credentialed sync: CAS login → lifelist CSV → import. Records status on user_ebird. */
export async function syncLifeListFromEbird(
	userId: number,
	opts?: { heartbeat?: () => Promise<{ cancel: boolean }> }
): Promise<SyncResult> {
	const creds = await query<{ login_username_enc: string | null; login_password_enc: string | null }>(
		'SELECT login_username_enc, login_password_enc FROM user_ebird WHERE user_id = $1',
		[userId]
	);
	const row = creds.rows[0];
	if (!row?.login_username_enc || !row.login_password_enc) {
		throw new EbirdLoginError('No eBird account credentials saved — add them in Settings.');
	}

	const hb = opts?.heartbeat;
	try {
		const jar = await casLogin(
			decryptSecret(row.login_username_enc),
			decryptSecret(row.login_password_enc)
		);
		if (hb) await hb();
		let csvRes: Response;
		try {
			csvRes = await followRedirects(await fetchWithJar(LIFELIST_CSV_URL, jar), jar);
		} catch (err) { // stale-safe: wraps the export transport error; no fenced call inside
			throw new EbirdUpstreamError(
				`Could not reach the eBird life-list export: ${err instanceof Error ? err.message : err}`,
				0
			);
		}
		const contentType = csvRes.headers.get('content-type') ?? '';
		const text = await readCountedText(csvRes);
		// Classification split (GROK Phase-3 P2, same class as the CAS legs):
		// a 5xx/429 export page after a SUCCESSFUL login is upstream trouble
		// and must retry — only a login-page/flow-change response blames auth.
		if (csvRes.status >= 500 || csvRes.status === 429) {
			throw new EbirdUpstreamError(
				`eBird life-list export returned HTTP ${csvRes.status}.`,
				csvRes.status
			);
		}
		if (!csvRes.ok) {
			throw new EbirdUpstreamError(
				`eBird life-list export returned HTTP ${csvRes.status} — the export URL may have moved.`,
				csvRes.status
			);
		}
		if (contentType.includes('text/html')) {
			throw new EbirdLoginError(
				'eBird login succeeded but the life-list export returned a page instead of CSV — the flow may have changed.'
			);
		}
		const result = await importLifeList(userId, parseLifeListCsv(text), 'ebird_sync');
		if (hb) await hb();
		// importLifeList wrote life_list_status/error ('ok' or 'partial').
		await claimFencedQuery(
			`UPDATE user_ebird SET life_list_synced_at = NOW() WHERE user_id = $1`,
			[userId],
			'life list synced'
		);
		// Install the post-CSV jar so the resolver's fetchAuthenticatedEbird
		// calls reuse this session (no second casLogin — GROK §1 pin).
		sessionMemo.set(userId, { jar, at: Date.now() });
		// LocID → coordinates for the life-list map (td-2fbfc1):
		// strictly AFTER the committed import + ok status, and FAIL-SOFT — a
		// resolution hiccup must never fail the sync or flip life_list_status;
		// the leftover unresolved count is disclosed on /life instead.
		// loc_resolution_status is a separate fail-soft channel (CC1 pin D).
		try {
			result.locs = await resolveLiferLocations(userId, {
				deadlineAt: Date.now() + RESOLVE_BUDGET_MS,
				heartbeat: opts?.heartbeat,
			});
			let locStatus = 'ok';
			if (result.locs.capped) locStatus = 'capped';
			else if (result.locs.stopped && result.locs.stopReason === 'auth') locStatus = 'error';
			else if (result.locs.stopped) locStatus = 'stopped';
			const locError = locStatus === 'error' ? 'eBird session could not authenticate' : null;
			await claimFencedQuery(
				`UPDATE user_ebird SET loc_resolution_status = $2, loc_resolution_error = $3 WHERE user_id = $1`,
				[userId, locStatus, locError],
				'loc resolution status'
			);
		} catch (err) {
			// A lost claim stops the sync here: no fail-soft status write.
			if (isStaleClaim(err)) throw err;
			result.locs = undefined;
			await claimFencedQuery(
				`UPDATE user_ebird SET loc_resolution_status = 'error', loc_resolution_error = $2 WHERE user_id = $1`,
				[userId, (err instanceof Error ? err.message : String(err)).slice(0, 300)],
				'loc resolution status'
			).catch(() => {});
		}
		return result;
	} catch (err) {
		// A lost claim is not a sync failure: the live claim owns the status.
		if (isStaleClaim(err)) throw err;
		const message = err instanceof Error ? err.message : String(err);
		await claimFencedQuery(
			`UPDATE user_ebird SET life_list_status = 'error', life_list_error = $2 WHERE user_id = $1`,
			[userId, message],
			'life list status'
		);
		throw err;
	}
}
