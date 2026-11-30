import type { Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { SESSION_COOKIE_NAME, validateSession } from '$server/session';
import { isSpecialInterestRequest } from '$lib/special-interest';
import { isHomeSearchRequest } from '$lib/home-search-request';
import { isTripVisitedRequest } from '$lib/trip-visited';
import { isSpeciesViewsRequest } from '$lib/species-views';
import { scopeOwnerId } from '$server/access';
import { redactPath } from '$lib/redact-path';
import { building, dev } from '$app/environment';
import { startMemorySampler } from '$server/process-health';
import { flushEbirdTrafficOnShutdown, startEbirdTrafficFlusher } from '$server/ebird-traffic';
import { recordSlowRequest } from '$server/page-timing';
import { isActivityRequest } from '$lib/usage-features';
import { isClientStallsRequest } from '$lib/client-stalls';
import { DEFAULT_THEME, isAppearanceRequest, themeDefinition, themeStyle } from '$lib/themes';
import {
	newTimingBag,
	PERF_LOG_SLOW_MS,
	perfLogLine,
	runWithTiming,
	serverTimingHeader,
	type TimingBag
} from '$server/request-timing';
import { requestStarted, startFreezeWatch } from '$server/freeze-watch';
import { startHubIndexWarmer } from '$server/hub-discovery';


// Server health (td-7739c2): sample this process's memory for the admin page.
// Not during a build, and not under Vitest (tests import hooks directly).
if (!building && !process.env.VITEST) startMemorySampler('web');
// Server freezes (td-b07462): notice when this process stops responding, and
// record which requests and operations were running.
if (!building && !process.env.VITEST) startFreezeWatch(__GIT_SHA__);
// Hotspot search index (td-877997): build it now, not on the first search
// after a deploy, and rebuild it within a minute of a data change.
if (!building && !process.env.VITEST) startHubIndexWarmer();
// eBird traffic metric (td-009031): flush this process's counts every minute
// and once more when adapter-node shuts down cleanly.
if (!building && !process.env.VITEST) {
	startEbirdTrafficFlusher();
	process.once('sveltekit:shutdown', () => void flushEbirdTrafficOnShutdown());
}

export const SESSION_COOKIE_OPTS = {
	path: '/',
	httpOnly: true,
	sameSite: 'strict' as const,
	secure: !dev,
	maxAge: 60 * 60 * 24 * 30
};

// td-4acf1a: /privacy is readable signed out; /join and /invite take their
// link from the URL fragment (never sent to the server) and authenticate
// with it in POST bodies, so they're public too — exact paths only.
const PUBLIC_PATHS = ['/login', '/api/health', '/api/internal/trip-places', '/privacy', '/join', '/invite'];
// Token-authenticated public pages: the URL token IS the credential (trip
// share links, td-8b959f follow-up). Prefix-matched; bare '/share' stays
// private (nothing lives there).
// '/api/ingest/' (td-eec7db): external-source connectors authenticate with
// their own bearer token in every route (external-sources/http.ts); there is
// no session. The trailing slash keeps look-alikes such as '/api/ingestx'
// behind login.
const PUBLIC_PREFIXES = ['/share/', '/api/ingest/'];

/** Exported for unit tests — the public surface is worth pinning. */
export function isPublicPath(path: string): boolean {
	return (
		PUBLIC_PATHS.some((p) => path === p) || PUBLIC_PREFIXES.some((p) => path.startsWith(p))
	);
}

export const handle: Handle = async ({ event, resolve }) => {
	const token = event.cookies.get(SESSION_COOKIE_NAME);

	if (token) {
		const user = await validateSession(token);
		if (user) {
			event.locals.user = user;
			event.locals.scopeId = scopeOwnerId(user);
		} else {
			event.cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
		}
	}

	const path = event.url.pathname;

	if (!isPublicPath(path) && !event.locals.user) {
		// /api/* consumers are programmatic (the jobs poller) — an expired
		// session must be a machine-readable 401, never the login-page 303
		// whose HTML would masquerade as a network failure (GROK #1).
		if (path.startsWith('/api/')) {
			return new Response(JSON.stringify({ error: 'Unauthorized' }), {
				status: 401,
				headers: { 'Content-Type': 'application/json' }
			});
		}
		if (event.request.method === 'GET') {
			// Path *and* query: a logged-out deep link like
			// /targets?place=…&dist=…&back=… must survive Login with its full
			// context, otherwise the /targets compatibility redirect that runs
			// afterwards has nothing left to preserve.
			const returnTo = encodeURIComponent(`${path}${event.url.search}`);
			throw redirect(303, `/login?returnTo=${returnTo}`);
		}
		return new Response(JSON.stringify({ error: 'Unauthorized' }), {
			status: 401,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	// Viewers may write their own appearance, browsing history, Special interest and
	// remembered Home search, never owner data — except checking a stop off on the
	// owner's trip (td-40a1b5), so people travelling together can both tick stops.
	if (event.locals.user?.role === 'viewer') {
		const method = event.request.method;
		// td-0753d0: viewers may POST load_enrichment (first-time species data,
		// communal reference data — does not touch the owner's sightings).
		// Check the FIRST action param only — ?/refresh_enrichment&/load_enrichment
		// must NOT pass (SvelteKit dispatches the first slash-prefixed key).
		const firstAction = event.url.searchParams.keys().next().value;
		const isAppearance = isAppearanceRequest(path, method, firstAction);
		const isLoadEnrichment =
			method === 'POST' &&
			path.startsWith('/species/') &&
			firstAction === '/load_enrichment';
		// Keep private settings/actions blocked; appearance changes only this user.
		// td-4acf1a: /join and /invite answer a signed-in viewer with their own
		// "you're signed in as…" screen and in-place sign-out (the actions gate
		// on the session themselves), so the viewer block must not pre-empt them.
		const isAccountLinkPage = path === '/join' || path === '/invite';
		if (method !== 'GET' && method !== 'HEAD' && path !== '/login' && !isAccountLinkPage && !isLoadEnrichment && !isAppearance && !isSpeciesViewsRequest(path, method, firstAction) && !isSpecialInterestRequest(path, method) && !isHomeSearchRequest(path, method, firstAction) && !isTripVisitedRequest(path, method, firstAction) && !isActivityRequest(path, method) && !isClientStallsRequest(path, method)) {
			return new Response('Read-only viewer — this action is not allowed.', { status: 403 });
		}
		// The separate appearance page never loads the credential-bearing page.
		if (path.startsWith('/settings') && !isAppearance) throw redirect(303, '/');
	}

	// Latency accounting (refactor plan Phase 1): the bag rides the request
	// via AsyncLocalStorage; db/eBird/Google/AI chokepoints record into it.
	const bag = newTimingBag();
	// In flight until the body finishes (or fails, or is cancelled), so a server
	// freeze can list what was running (td-b07462).
	const ended = requestStarted(event.route?.id ?? null, event.request.method);
	let response: Response;
	try {
		response = await runWithTiming(bag, () => resolve(event, {
			transformPageChunk: ({ html }) => {
				// Read AFTER actions run, so a normal form POST paints the saved theme.
				const theme = event.locals.user?.theme ?? DEFAULT_THEME;
				return html.replace('%birds.theme%', theme)
					.replace('%birds.theme-style%', themeStyle(theme))
					.replace('%birds.theme-color%', themeDefinition(theme).colors.bg);
			}
		}));
	} catch (err) {
		ended();
		throw err;
	}
	// SSR responses previously carried NO Cache-Control, which let browsers
	// (Safari especially) reuse them heuristically from disk cache — stale
	// pages after data changed, and authenticated content on shared disks.
	// Every dynamic response is per-user and must never be cached; the hashed
	// /_app/immutable assets are served outside this hook and keep their
	// long-lived caching. Routes that explicitly set a policy win.
	if (!response.headers.has('cache-control')) {
		response.headers.set('cache-control', 'private, no-store');
	}
	// Server-Timing measures the SHELL: resolve() returns when the shell is
	// ready, but a streamed page's deferred chunks drain into the body
	// afterwards (CODEX1 P1-2). The stdout perf line below fires at body
	// completion and covers the whole response — two numbers, kept apart.
	const shellMs = Date.now() - bag.startedAt;
	response.headers.set('server-timing', serverTimingHeader(bag, shellMs));
	// td-4acf1a: the stdout perf line never carries a trip share token. The
	// resolved route decides first, so no spelling of the path can matter
	// (CODEX1 code #8); redactPath covers everything else.
	return withBodyCompletionLog(response, loggedPath(event), bag, shellMs, {
		routeId: event.route?.id ?? null,
		method: event.request.method
	}, ended);
};

/** Performance panel (td-67b481): persist slow requests, not in builds/tests. */
const RECORD_SLOW_REQUESTS = !building && !process.env.VITEST;

/**
 * Count '<' bytes — every tag, opening and closing, so roughly 2x the element
 * count. A PROXY for DOM size, not an exact node count: text containing a
 * literal '<' inflates it slightly. Safe to scan raw bytes rather than decode,
 * because '<' is ASCII 0x3C and UTF-8 continuation bytes are all >= 0x80, so
 * it can never appear inside a multi-byte character.
 */
function countTags(chunk: Uint8Array): number {
	let n = 0;
	for (let i = 0; i < chunk.length; i++) if (chunk[i] === 0x3c) n++;
	return n;
}

/**
 * Wrap the response body so one perf line hits stdout when the stream
 * finishes (close OR client cancel — a TransformStream's flush misses
 * cancel, so this pumps a reader instead). Never touches status/headers;
 * body-less responses (redirects, 204s) log immediately.
 */
function withBodyCompletionLog(
	response: Response,
	pathname: string,
	bag: TimingBag,
	shellMs: number,
	request: { routeId: string | null; method: string },
	ended: () => void = () => {}
): Response {
	// Document weight, the third cost hiding inside "the page is slow": server
	// time (shell=), transfer+parse (bytes=), and hydration — which scales with
	// DOM size, approximated by tags=. All three now read off one line instead
	// of being guessed at. `bytes` is exact; see countTags for what tags= is.
	let bytes = 0;
	let tags = 0;
	// Only HTML is worth tag-counting: JSON bodies have no DOM to hydrate, and
	// static assets would pay the scan for nothing.
	const isHtml = (response.headers.get('content-type') ?? '').includes('text/html');
	let fired = false;
	const fire = () => {
		if (fired) return;
		fired = true;
		ended();
		const totalMs = Date.now() - bag.startedAt;
		const memory = process.memoryUsage();
		if (dev || totalMs > PERF_LOG_SLOW_MS) {
			console.log(
				perfLogLine(pathname, response.status, shellMs, totalMs, bag, {
					bytes,
					tags: isHtml ? tags : null
				}, memory)
			);
		}
		// The same slow requests the prod log keeps, stored for Admin → Metrics.
		// Fire-and-forget: the response has already been sent.
		if (RECORD_SLOW_REQUESTS && totalMs > PERF_LOG_SLOW_MS) {
			void recordSlowRequest({
				routeId: request.routeId,
				method: request.method,
				status: response.status,
				shellMs,
				totalMs,
				bytes,
				tags: isHtml ? tags : null,
				bag,
				rssBytes: memory.rss,
				heapBytes: memory.heapUsed,
				version: __GIT_SHA__,
				finishedAt: bag.startedAt + totalMs
			});
		}
	};
	const body = response.body;
	if (!body) {
		fire();
		return response;
	}
	const reader = body.getReader();
	const wrapped = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					controller.close();
					fire();
					return;
				}
				bytes += value.byteLength;
				if (isHtml) tags += countTags(value);
				controller.enqueue(value);
			} catch (err) {
				fire();
				controller.error(err);
			}
		},
		cancel(reason) {
			fire();
			return reader.cancel(reason);
		}
	});
	return new Response(wrapped, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers
	});
}

/** The path as the perf log records it: never a credential (td-4acf1a). */
export function loggedPath(event: { url: URL; route?: { id: string | null } | null }): string {
	const id = event.route?.id ?? null;
	if (id?.startsWith('/share/trip/[token]')) return `/share/trip/redacted${id.slice('/share/trip/[token]'.length)}`;
	return redactPath(event.url.pathname);
}
