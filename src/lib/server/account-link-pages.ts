/**
 * Server side of the two account-link pages, /join (group link) and /invite
 * (personal invite or reset) — td-4acf1a. The token arrives only in POST
 * bodies (the page took it from the URL fragment). Every action refuses to
 * touch accounts while any session is present: the page then offers an
 * in-place sign-out (`signout`) and checks again.
 */
import { fail, redirect, type Cookies, type RequestEvent } from '@sveltejs/kit';
import { hashPassword } from '$server/auth';
import { destroySession, SESSION_COOKIE_NAME } from '$server/session';
import { SESSION_COOKIE_OPTS } from '../../hooks.server';
import {
	AccountClash,
	cleanEmail,
	hashToken,
	joinViaSignupLink,
	notifyJoin,
	passwordProblem,
	personalLinkState,
	redeemLink,
	signupLinkState,
	TOKEN_RE,
	USERNAME_RE
} from '$server/account-links';
import {
	admitCheap,
	ARGON_SLOTS,
	ARGON_WAIT_MS,
	guardedAttempt,
	LINK_CHECK_GLOBAL,
	LINK_GLOBAL,
	LINK_PER_TOKEN
} from '$server/rate-limit';

type Kind = 'join' | 'invite';
type Joined = Extract<Awaited<ReturnType<typeof joinViaSignupLink>>, { ok: true }>;
type JoinOutcome = { refused?: string; clash?: AccountClash; joined?: Joined };
type RedeemOutcome = { refused?: string; sessionId?: string; purpose?: 'invite' | 'reset' };

const tokenKey = (token: string) => hashToken(token).slice(0, 24);

function signedIn(event: RequestEvent): { name: string } | null {
	return event.locals.user ? { name: event.locals.user.display_name } : null;
}

/** ?/check: what the link is, read-only — or that this browser is signed in. */
export async function checkAction(event: RequestEvent, kind: Kind) {
	const admit = admitCheap(LINK_CHECK_GLOBAL);
	if (!admit.ok) {
		event.setHeaders({ 'retry-after': String(admit.retryAfterSec) });
		return fail(429, { state: 'busy' as const });
	}
	const form = await event.request.formData();
	const token = (form.get('token') ?? '').toString();
	const who = signedIn(event);
	if (who) return { state: 'signed_in' as const, name: who.name };
	if (!TOKEN_RE.test(token)) return { state: 'invalid' as const };
	return kind === 'join' ? await signupLinkState(token) : await personalLinkState(token);
}

/** ?/signout: end this browser's session in place, so the link can be used. */
export async function signoutAction(event: RequestEvent) {
	const token = event.cookies.get(SESSION_COOKIE_NAME);
	if (token) await destroySession(token);
	event.cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
	return { signedOut: true as const };
}

function setSession(cookies: Cookies, sessionId: string) {
	cookies.set(SESSION_COOKIE_NAME, sessionId, SESSION_COOKIE_OPTS);
}

/** ?/join: make an account through a group link. */
export async function joinAction(event: RequestEvent) {
	if (event.locals.user) return fail(409, { state: 'signed_in' as const, name: event.locals.user.display_name });
	const form = await event.request.formData();
	const token = (form.get('token') ?? '').toString();
	const displayName = (form.get('display_name') ?? '').toString().trim();
	const username = (form.get('username') ?? '').toString().trim().toLowerCase();
	const password = (form.get('password') ?? '').toString();
	const confirm = (form.get('confirm') ?? '').toString();
	const email = cleanEmail(form.get('email'));
	const values = { displayName, username, email: (form.get('email') ?? '').toString() };
	// Field problems cost nothing: no password is checked or hashed.
	if (!displayName || displayName.length > 60) return fail(400, { ...values, error: 'Enter your name (up to 60 characters).', field: 'display_name' });
	if (!USERNAME_RE.test(username))
		return fail(400, { ...values, error: 'Username: 3–32 characters, lowercase letters, numbers or underscores (no spaces or @).', field: 'username' });
	const problem = passwordProblem(password, confirm);
	if (problem) return fail(400, { ...values, error: problem === "The two passwords don't match." ? "Those passwords don't match." : problem, field: 'password' });
	if (!email.ok) return fail(400, { ...values, error: "That email address doesn't look right.", field: 'email' });
	if (!TOKEN_RE.test(token)) return fail(400, { ...values, state: 'invalid' as const });

	const attempt = await guardedAttempt<JoinOutcome>({
		buckets: [{ limit: LINK_GLOBAL }, { limit: LINK_PER_TOKEN, key: tokenKey(token) }],
		slots: ARGON_SLOTS,
		waitMs: ARGON_WAIT_MS,
		work: async () => {
			// A link that can't be used is a failed try (and costs no hash).
			const st = await signupLinkState(token);
			if (st.state !== 'ok') return { value: { refused: st.state }, charge: true };
			const passwordHash = await hashPassword(password);
			try {
				const r = await joinViaSignupLink(token, { username, displayName, email: email.email, passwordHash });
				return r.ok ? { value: { joined: r }, charge: false } : { value: { refused: r.state }, charge: true };
			} catch (err) { // stale-safe: a web request, never under a job claim; maps a username/email clash, rethrows the rest
				if (err instanceof AccountClash) return { value: { clash: err }, charge: false };
				throw err;
			}
		}
	});
	if (attempt.kind === 'limited') {
		event.setHeaders({ 'retry-after': String(attempt.retryAfterSec) });
		return fail(429, { ...values, error: 'Too many tries. Wait a few minutes and try again.' });
	}
	if (attempt.kind === 'busy') return fail(503, { ...values, error: 'Busy, try again in a moment.' });
	const v = attempt.value;
	if (v.clash) return fail(409, { ...values, error: v.clash.message, field: v.clash.field });
	if (v.refused) return fail(410, { ...values, state: v.refused });
	const joined = v.joined!;
	setSession(event.cookies, joined.sessionId);
	// After the commit; never awaited into the response's outcome.
	void notifyJoin({ userId: joined.userId, label: joined.label, createdBy: joined.createdBy, displayName });
	throw redirect(303, '/welcome');
}

/** ?/redeem: set a password through a personal invite or reset link. */
export async function redeemAction(event: RequestEvent) {
	if (event.locals.user) return fail(409, { state: 'signed_in' as const, name: event.locals.user.display_name });
	const form = await event.request.formData();
	const token = (form.get('token') ?? '').toString();
	const password = (form.get('password') ?? '').toString();
	const confirm = (form.get('confirm') ?? '').toString();
	const problem = passwordProblem(password, confirm);
	if (problem) return fail(400, { error: problem === "The two passwords don't match." ? "Those passwords don't match." : problem, field: 'password' });
	if (!TOKEN_RE.test(token)) return fail(400, { state: 'invalid' as const });

	const attempt = await guardedAttempt<RedeemOutcome>({
		buckets: [{ limit: LINK_GLOBAL }, { limit: LINK_PER_TOKEN, key: tokenKey(token) }],
		slots: ARGON_SLOTS,
		waitMs: ARGON_WAIT_MS,
		work: async () => {
			const st = await personalLinkState(token);
			if (st.state !== 'ok') return { value: { refused: st.state }, charge: true };
			const r = await redeemLink(token, await hashPassword(password));
			return r.ok ? { value: { sessionId: r.sessionId, purpose: st.purpose }, charge: false } : { value: { refused: r.state }, charge: true };
		}
	});
	if (attempt.kind === 'limited') {
		event.setHeaders({ 'retry-after': String(attempt.retryAfterSec) });
		return fail(429, { error: 'Too many tries. Wait a few minutes and try again.' });
	}
	if (attempt.kind === 'busy') return fail(503, { error: 'Busy, try again in a moment.' });
	const v = attempt.value;
	if (v.refused) return fail(410, { state: v.refused });
	setSession(event.cookies, v.sessionId!);
	throw redirect(303, v.purpose === 'invite' ? '/welcome' : '/');
}
