/**
 * td-4acf1a (CODEX1 re-review #10): a wrong password and a broken verifier
 * are different answers. A stored value that isn't an argon2 hash can never
 * match (false). A verifier failure on a well-formed hash is
 * PasswordCheckError, and sign-in then says "try again" (503) without
 * using up the person's failed-try budget.
 */
import { describe, expect, it, vi } from 'vitest';
import { PasswordCheckError, verifyPassword } from '$server/auth';

describe('verifyPassword', () => {
	it('a stored value that is not an argon2 hash is just false', async () => {
		for (const h of ['!unset', 'x', '', '$2b$10$abcdefghijklmnopqrstuv']) expect(await verifyPassword(h, 'pw')).toBe(false);
	});

	it("a well-formed hash the verifier can't use throws PasswordCheckError", async () => {
		const bad = '$argon2id$v=19$m=1,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
		await expect(verifyPassword(bad, 'pw')).rejects.toBeInstanceOf(PasswordCheckError);
	});
});

describe('sign-in when the verifier fails', () => {
	it('answers 503 and never charges the failed-try budget', async () => {
		vi.resetModules();
		vi.doMock('$server/auth', async (orig) => {
			const real = await orig<typeof import('$server/auth')>();
			return {
				...real,
				findUserByUsername: async () => ({
					id: 1,
					username: 'ann',
					display_name: 'Ann',
					role: 'user',
					password_hash: '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
					home_lat: null,
					home_lon: null,
					last_login_at: null
				}),
				verifyPassword: async () => {
					throw new real.PasswordCheckError(new Error('out of memory'));
				}
			};
		});
		const { actions } = await import('./+page.server');
		const form = () => {
			const f = new FormData();
			f.set('username', 'verifier-failure-ann');
			f.set('password', 'whatever');
			return f;
		};
		// More than the per-username budget (10): a charged failure would turn into 429.
		for (let i = 0; i < 12; i++) {
			const r = (await (actions.login as (e: unknown) => Promise<unknown>)({
				cookies: { set: () => {}, get: () => undefined },
				request: new Request('http://localhost/login?/login', { method: 'POST', body: form() }),
				url: new URL('http://localhost/login'),
				setHeaders: () => {}
			})) as { status: number; data: { error: string } };
			expect(r.status).toBe(503);
			expect(r.data.error).toMatch(/isn't working right now/);
		}
		vi.doUnmock('$server/auth');
	});
});
