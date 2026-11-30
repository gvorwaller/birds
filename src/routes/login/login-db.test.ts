/**
 * td-4acf1a Slice 1: sign-in against birds_test. A successful sign-in sets a
 * session; failed tries are limited per username (429 with Retry-After) and a
 * success never counts; and a password changed between the check and the
 * session write mints no session (CODEX1 #2).
 *
 * Fixture ownership: users `xl<run>…` with known passwords, deleted by id
 * (sessions cascade).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { isRedirect } from '@sveltejs/kit';
import { loadTestEnv, requireTestDb } from '$server/testing/test-env';
import { query } from '$lib/db';

const hook = vi.hoisted(() => ({ afterVerify: null as null | (() => Promise<void>) }));
vi.mock('$server/auth', async (orig) => {
	const real = await orig<typeof import('$server/auth')>();
	return {
		...real,
		verifyPassword: async (hash: string, pw: string) => {
			const ok = await real.verifyPassword(hash, pw);
			if (hook.afterVerify) await hook.afterVerify();
			return ok;
		}
	};
});

import { hashPassword } from '$server/auth';
import { actions } from './+page.server';

loadTestEnv();
await requireTestDb(query);

const RUN = randomUUID().replaceAll('-', '').slice(0, 10);
const PASSWORD = 'correct horse battery';
const ids: number[] = [];

async function user(name: string): Promise<{ id: number; username: string }> {
	const username = `xl${RUN}${name}`;
	const r = await query<{ id: number }>(
		`INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $2, $3, 'user') RETURNING id`,
		[username, `XL ${name}`, await hashPassword(PASSWORD)]
	);
	ids.push(r.rows[0].id);
	return { id: r.rows[0].id, username };
}

function login(username: string, password: string) {
	const cookies = new Map<string, string>();
	const headers: Record<string, string> = {};
	const body = new URLSearchParams({ username, password });
	const ev = {
		request: new Request('http://localhost/login?/login', { method: 'POST', body }),
		url: new URL('http://localhost/login'),
		cookies: { set: (k: string, v: string) => cookies.set(k, v), get: () => undefined, delete: () => {} },
		setHeaders: (h: Record<string, string>) => Object.assign(headers, h)
	};
	return (actions.login as (e: unknown) => Promise<unknown>)(ev).then(
		(r) => ({ result: r as { status: number; data: { error: string } }, cookies, headers, redirected: false }),
		(e) => {
			if (isRedirect(e)) return { result: null, cookies, headers, redirected: true };
			throw e;
		}
	);
}

const sessions = async (id: number) =>
	Number((await query<{ n: string }>('SELECT count(*) AS n FROM sessions WHERE user_id = $1', [id])).rows[0].n);

beforeAll(async () => {});
afterAll(async () => {
	hook.afterVerify = null;
	if (ids.length) await query('DELETE FROM users WHERE id = ANY($1::int[])', [ids]);
});

describe('sign-in', () => {
	it('signs in, records the sign-in and sets the session cookie', async () => {
		const u = await user('ok');
		const r = await login(u.username, PASSWORD);
		expect(r.redirected).toBe(true);
		expect(r.cookies.get('birds_session')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(await sessions(u.id)).toBe(1);
		const last = await query<{ last_login_at: Date | null }>('SELECT last_login_at FROM users WHERE id = $1', [u.id]);
		expect(last.rows[0].last_login_at).not.toBeNull();
	});

	it('limits failed tries per username with Retry-After; successes never count', async () => {
		const u = await user('lim');
		for (let i = 0; i < 5; i++) expect((await login(u.username, PASSWORD)).redirected).toBe(true);
		for (let i = 0; i < 10; i++) expect((await login(u.username, 'wrong')).result?.status).toBe(401);
		const r = await login(u.username, PASSWORD);
		expect(r.result?.status).toBe(429);
		expect(r.result?.data.error).toMatch(/Too many sign-in attempts/);
		expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
		// Another username is unaffected, and so is an unknown one's own budget.
		const other = await user('other');
		expect((await login(other.username, PASSWORD)).redirected).toBe(true);
	});

	it('mints no session when the password changed after it was checked', async () => {
		const u = await user('race');
		hook.afterVerify = async () => {
			hook.afterVerify = null;
			await query('UPDATE users SET password_hash = $2 WHERE id = $1', [u.id, await hashPassword('a new one')]);
		};
		const r = await login(u.username, PASSWORD);
		expect(r.redirected).toBe(false);
		expect(r.result?.status).toBe(401);
		expect(r.cookies.size).toBe(0);
		expect(await sessions(u.id)).toBe(0);
	});
});
