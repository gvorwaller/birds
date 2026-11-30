import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { findUserByUsername, PasswordCheckError, verifyPassword, type DbUser } from '$server/auth';
import { createSession, destroySession, SESSION_COOKIE_NAME } from '$server/session';
import { withTransaction } from '$lib/db';
import {
	ARGON_SLOTS,
	ARGON_WAIT_MS,
	guardedAttempt,
	LOGIN_GLOBAL,
	LOGIN_PER_USER,
	usernameKey
} from '$server/rate-limit';
import { SESSION_COOKIE_OPTS } from '../../hooks.server';

const DUMMY_HASH =
	'$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function safeReturnTo(value: string | null): string | null {
	if (!value) return null;
	if (!value.startsWith('/')) return null;
	if (value.startsWith('//')) return null;
	if (value === '/login') return null;
	return value;
}

export const load: PageServerLoad = ({ locals, url }) => {
	if (locals.user) {
		const returnTo = safeReturnTo(url.searchParams.get('returnTo'));
		throw redirect(303, returnTo ?? '/');
	}
	return {};
};

export const actions: Actions = {
	login: async ({ cookies, request, url, setHeaders }) => {
		const form = await request.formData();
		const username = (form.get('username') ?? '').toString().trim().toLowerCase();
		const password = (form.get('password') ?? '').toString();

		if (!username || !password) {
			return fail(400, { username, error: 'Enter a username and password.' });
		}

		// td-4acf1a: failed tries are limited per username and overall; a
		// successful sign-in costs nothing (rate-limit.ts).
		const attempt = await guardedAttempt({
			buckets: [{ limit: LOGIN_GLOBAL }, { limit: LOGIN_PER_USER, key: usernameKey(username) }],
			slots: ARGON_SLOTS,
			waitMs: ARGON_WAIT_MS,
			work: async (): Promise<{ value: DbUser | null | 'unavailable'; charge: boolean }> => {
				const user = await findUserByUsername(username);
				try {
					if (!user) {
						await verifyPassword(DUMMY_HASH, password);
						return { value: null, charge: true };
					}
					const ok = await verifyPassword(user.password_hash, password);
					return ok ? { value: user, charge: false } : { value: null, charge: true };
				} catch (err) { // stale-safe: a web request; only the verifier's own failure is mapped, the rest rethrown
					// The verifier failed, not the person (CODEX1 re-review #10).
					if (err instanceof PasswordCheckError) return { value: 'unavailable' as const, charge: false };
					throw err;
				}
			}
		});
		if (attempt.kind === 'limited') {
			setHeaders({ 'retry-after': String(attempt.retryAfterSec) });
			return fail(429, { username, error: 'Too many sign-in attempts. Wait a few minutes and try again.' });
		}
		if (attempt.kind === 'busy') {
			return fail(503, { username, error: 'Busy, try again in a moment.' });
		}
		if (attempt.value === 'unavailable')
			return fail(503, { username, error: "Sign-in isn't working right now. Try again in a minute." });
		const user = attempt.value;
		if (!user) return fail(401, { username, error: 'Username or password is incorrect.' });

		// The password was checked against a hash read earlier. Only mint the
		// session if that is still the account's password: a reset or change
		// committed in between wins (td-4acf1a, CODEX1 #2).
		const sessionId = await withTransaction(async (c) => {
			const cur = await c.query<{ password_hash: string }>(
				'SELECT password_hash FROM users WHERE id = $1 FOR UPDATE',
				[user.id]
			);
			if (cur.rows[0]?.password_hash !== user.password_hash) return null;
			await c.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
			return createSession(user.id, c);
		});
		if (!sessionId) return fail(401, { username, error: 'Username or password is incorrect.' });
		cookies.set(SESSION_COOKIE_NAME, sessionId, SESSION_COOKIE_OPTS);

		const returnTo = safeReturnTo(url.searchParams.get('returnTo'));
		throw redirect(303, returnTo ?? '/');
	},

	logout: async ({ cookies }) => {
		const token = cookies.get(SESSION_COOKIE_NAME);
		if (token) {
			await destroySession(token);
			cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
		}
		throw redirect(303, '/login');
	}
};
