/**
 * td-4acf1a: the account pages' actions against birds_test — /join, /invite,
 * Settings → Account (change password, delete my account), the admin link
 * actions, and Get started's account binding.
 *
 * Fixture ownership: users `xp<run>…` (deleted by id) and group links they
 * issue (deleted by id through the test-only owner connection). Group links
 * are always issued by a fixture admin WITHOUT push devices, and the push
 * transport is a stub besides (CODEX1 code #2): a join's notification can
 * never reach a real device in the snapshot, even if recipient selection
 * regressed. The real selection is tested in account-links-db.test.ts with an
 * injected sender.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { isRedirect } from '@sveltejs/kit';
import { loadTestEnv, requireTestDb } from '$server/testing/test-env';
import { withOwnerDb } from '$server/testing/owner-db';
import { query } from '$lib/db';

const push = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));
vi.mock('$server/push', async (orig) => ({ ...(await orig<typeof import('$server/push')>()), sendWebPush: push.send }));

const hook = vi.hoisted(() => ({ afterVerify: null as null | (() => Promise<void>) }));
vi.mock('$server/auth', async (orig) => {
	const real = await orig<typeof import('$server/auth')>();
	return {
		...real,
		verifyPassword: async (hash: string, pw: string) => {
			const ok = await real.verifyPassword(hash, pw);
			if (hook.afterVerify) {
				const f = hook.afterVerify;
				hook.afterVerify = null;
				await f();
			}
			return ok;
		}
	};
});

import { hashPassword } from '$server/auth';
import { createSignupLink, inviteUser, issueLink } from '$server/account-links';
import { actions as joinActions } from './join/+page.server';
import { actions as inviteActions } from './invite/+page.server';
import { actions as settingsActions } from './settings/+page.server';
import { actions as welcomeActions, load as welcomeLoad } from './welcome/+page.server';

loadTestEnv();
await requireTestDb(query);

const RUN = randomUUID().replaceAll('-', '').slice(0, 8);
const userIds: number[] = [];
const groupIds: number[] = [];
let n = 0;
const uname = (t: string) => `xp${RUN}${t}${n++}`;
const PW = 'a good password';

afterAll(async () => {
	if (userIds.length) await query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
	if (groupIds.length) await withOwnerDb((c) => c.query('DELETE FROM signup_links WHERE id = ANY($1::bigint[])', [groupIds]));
	expect((await query('SELECT 1 FROM users WHERE username LIKE $1', [`xp${RUN}%`])).rowCount).toBe(0);
});

type U = { id: number; username: string; role: 'admin' | 'user' | 'viewer'; display_name: string; views_user_id: null; theme: 'light' };
async function account(role: U['role'] = 'user', password = PW): Promise<U> {
	const username = uname(role[0]);
	const r = await query<{ id: number }>(
		`INSERT INTO users (username, display_name, password_hash, role, last_login_at) VALUES ($1, $2, $3, $4, now()) RETURNING id`,
		[username, `XP ${role}`, await hashPassword(password), role]
	);
	userIds.push(r.rows[0].id);
	return { id: r.rows[0].id, username, role, display_name: `XP ${role}`, views_user_id: null, theme: 'light' };
}
async function session(userId: number): Promise<string> {
	const id = `xp-${RUN}-${n++}`;
	await query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [id, userId]);
	return id;
}
const sessionsOf = async (id: number) => (await query<{ id: string }>('SELECT id FROM sessions WHERE user_id = $1', [id])).rows.map((r) => r.id);

/** A fake RequestEvent with a cookie jar. */
function ev(path: string, fields: Record<string, string>, opts: { user?: U | null; cookie?: string } = {}) {
	const jar = new Map<string, string>();
	if (opts.cookie) jar.set('birds_session', opts.cookie);
	const headers: Record<string, string> = {};
	return {
		event: {
			locals: { user: opts.user ?? undefined, scopeId: opts.user?.id },
			request: new Request(`http://localhost${path}`, { method: 'POST', body: new URLSearchParams(fields) }),
			url: new URL(`http://localhost${path}`),
			cookies: {
				get: (k: string) => jar.get(k),
				set: (k: string, v: string) => void jar.set(k, v),
				delete: (k: string) => void jar.delete(k)
			},
			setHeaders: (h: Record<string, string>) => Object.assign(headers, h)
		},
		jar,
		headers
	};
}
async function run(action: unknown, e: { event: unknown }) {
	try {
		return { result: (await (action as (x: unknown) => Promise<unknown>)(e.event)) as { status?: number; data?: Record<string, unknown> } & Record<string, unknown>, redirect: null as string | null };
	} catch (err) {
		if (isRedirect(err)) return { result: null, redirect: err.location };
		throw err;
	}
}

describe('/join', () => {
	async function group(seats = 3) {
		const issuer = await account('admin'); // no push devices
		const g = await createSignupLink({ actorId: issuer.id, label: `XP ${RUN}`, maxUses: seats, days: 30 });
		groupIds.push(g.id);
		return g;
	}

	it('check says what the link is; a signed-in browser is told so instead', async () => {
		const g = await group();
		const a = await run(joinActions.check, ev('/join?/check', { token: g.token }));
		expect(a.result).toMatchObject({ state: 'ok', label: `XP ${RUN}`, seatsLeft: 3 });
		const me = await account();
		const b = await run(joinActions.check, ev('/join?/check', { token: g.token }, { user: me }));
		expect(b.result).toEqual({ state: 'signed_in', name: me.display_name });
		const c = await run(joinActions.check, ev('/join?/check', { token: 'nope' }));
		expect(c.result).toEqual({ state: 'invalid' });
	});

	it('makes the account, signs it in and goes to Get started', async () => {
		const g = await group();
		const username = uname('j');
		const e = ev('/join?/join', { token: g.token, display_name: 'Joan', username: username.toUpperCase(), password: PW, confirm: PW });
		const r = await run(joinActions.join, e);
		expect(r.redirect).toBe('/welcome');
		const u = await query<{ id: number; role: string }>('SELECT id, role FROM users WHERE username = $1', [username]);
		userIds.push(u.rows[0].id);
		expect(u.rows[0].role).toBe('user');
		expect(await sessionsOf(u.rows[0].id)).toEqual([e.jar.get('birds_session')]);
		await new Promise((r) => setTimeout(r, 50)); // the notification is fire-and-forget
		expect(push.send).not.toHaveBeenCalled();
	});

	it('field problems and a taken username cost nothing and keep what was typed', async () => {
		const g = await group();
		const bad = await run(joinActions.join, ev('/join?/join', { token: g.token, display_name: 'X', username: 'has space', password: PW, confirm: PW }));
		expect(bad.result?.status).toBe(400);
		expect(bad.result?.data).toMatchObject({ field: 'username', displayName: 'X' });
		const mismatch = await run(joinActions.join, ev('/join?/join', { token: g.token, display_name: 'X', username: uname('m'), password: PW, confirm: 'other' }));
		expect(mismatch.result?.data).toMatchObject({ field: 'password', error: "Those passwords don't match." });
		const taken = await account();
		const clash = await run(joinActions.join, ev('/join?/join', { token: g.token, display_name: 'X', username: taken.username, password: PW, confirm: PW }));
		expect(clash.result?.status).toBe(409);
		expect(clash.result?.data).toMatchObject({ field: 'username' });
	});

	it('a signed-in browser changes nothing', async () => {
		const g = await group();
		const me = await account();
		const r = await run(joinActions.join, ev('/join?/join', { token: g.token, display_name: 'X', username: uname('s'), password: PW, confirm: PW }, { user: me }));
		expect(r.result?.status).toBe(409);
		expect(r.result?.data).toMatchObject({ state: 'signed_in' });
	});

	it('signs out in place', async () => {
		const me = await account();
		const sid = await session(me.id);
		const e = ev('/join?/signout', {}, { user: me, cookie: sid });
		const r = await run(joinActions.signout, e);
		expect(r.result).toEqual({ signedOut: true });
		expect(e.jar.has('birds_session')).toBe(false);
		expect(await sessionsOf(me.id)).toEqual([]);
	});
});

describe('/invite', () => {
	it('sets the password, signs out elsewhere, and an invite goes to Get started', async () => {
		const admin = await account('admin');
		const l = await inviteUser({ actorId: admin.id, username: uname('i'), displayName: 'Ivy', email: null });
		userIds.push(l.userId);
		const old = await session(l.userId);
		const check = await run(inviteActions.check, ev('/invite?/check', { token: l.token }));
		expect(check.result).toMatchObject({ state: 'ok', purpose: 'invite', username: l.username });
		const e = ev('/invite?/redeem', { token: l.token, password: PW, confirm: PW });
		const r = await run(inviteActions.redeem, e);
		expect(r.redirect).toBe('/welcome');
		expect(await sessionsOf(l.userId)).toEqual([e.jar.get('birds_session')]);
		expect(await sessionsOf(l.userId)).not.toContain(old);
		const again = await run(inviteActions.redeem, ev('/invite?/redeem', { token: l.token, password: PW, confirm: PW }));
		expect(again.result).toMatchObject({ status: 410, data: { state: 'used' } });
	});

	it('a reset goes Home', async () => {
		const admin = await account('admin');
		const me = await account();
		const l = await issueLink({ actorId: admin.id, userId: me.id });
		if (!('token' in l)) throw new Error('expected a link');
		expect(l.purpose).toBe('reset');
		const r = await run(inviteActions.redeem, ev('/invite?/redeem', { token: l.token, password: 'a new password', confirm: 'a new password' }));
		expect(r.redirect).toBe('/');
	});
});

describe('Settings → Account', () => {
	it('changes the password: other sessions end, this browser gets a fresh one', async () => {
		const me = await account();
		const here = await session(me.id);
		const elsewhere = await session(me.id);
		const e = ev('/settings?/change_password', { accountId: String(me.id), current_password: PW, new_password: 'brand new one', confirm_password: 'brand new one' }, { user: me, cookie: here });
		const r = await run(settingsActions.change_password, e);
		expect(r.result).toMatchObject({ ok: true });
		const left = await sessionsOf(me.id);
		expect(left).toHaveLength(1);
		expect(left).not.toContain(here);
		expect(left).not.toContain(elsewhere);
		expect(e.jar.get('birds_session')).toBe(left[0]);
	});

	it('refuses a wrong current password, a typo, and a form drawn for another account', async () => {
		const me = await account();
		const here = await session(me.id);
		const wrong = await run(settingsActions.change_password, ev('/settings?/change_password', { accountId: String(me.id), current_password: 'nope', new_password: 'brand new one', confirm_password: 'brand new one' }, { user: me, cookie: here }));
		expect(wrong.result?.status).toBe(400);
		const typo = await run(settingsActions.change_password, ev('/settings?/change_password', { accountId: String(me.id), current_password: PW, new_password: 'brand new one', confirm_password: 'brand new two' }, { user: me, cookie: here }));
		expect(typo.result?.status).toBe(400);
		const other = await run(settingsActions.change_password, ev('/settings?/change_password', { accountId: String(me.id + 1), current_password: PW, new_password: 'brand new one', confirm_password: 'brand new one' }, { user: me, cookie: here }));
		expect(other.result?.status).toBe(409);
		expect(await sessionsOf(me.id)).toEqual([here]);
	});

	it('a password changed meanwhile wins (409), and nothing else moves', async () => {
		const me = await account();
		const here = await session(me.id);
		hook.afterVerify = async () => {
			await query('UPDATE users SET password_hash = $2 WHERE id = $1', [me.id, await hashPassword('set elsewhere')]);
		};
		const r = await run(settingsActions.change_password, ev('/settings?/change_password', { accountId: String(me.id), current_password: PW, new_password: 'brand new one', confirm_password: 'brand new one' }, { user: me, cookie: here }));
		expect(r.result?.status).toBe(409);
		expect(await sessionsOf(me.id)).toEqual([here]);
	});

	it('deletes an ordinary account and signs it out; an admin is refused', async () => {
		const me = await account();
		const e = ev('/settings?/delete_my_account', { accountId: String(me.id), confirm_username: me.username }, { user: me });
		const r = await run(settingsActions.delete_my_account, e);
		expect(r.redirect).toBe('/login');
		expect((await query('SELECT 1 FROM users WHERE id = $1', [me.id])).rowCount).toBe(0);
		const adm = await account('admin');
		const a = await run(settingsActions.delete_my_account, ev('/settings?/delete_my_account', { accountId: String(adm.id), confirm_username: adm.username }, { user: adm }));
		expect(a.result?.status).toBe(403);
	});
});

describe('admin link actions', () => {
	it('are admin-only', async () => {
		const me = await account();
		for (const [name, fields] of [
			['invite_user', { username: uname('z'), display_name: 'Z' }],
			['create_group_link', { label: 'X', seats: '5', days: '5' }],
			['issue_link', { user_id: String(me.id) }],
			['cancel_link', { user_id: String(me.id) }],
			['cancel_group_link', { link_id: '1' }]
		] as const) {
			const r = await run(settingsActions[name], ev(`/settings?/${name}`, fields, { user: me }));
			expect(r.result?.status, name).toBe(403);
		}
	});

	it('an invite returns the one-time link, carried in the fragment', async () => {
		const admin = await account('admin');
		const username = uname('v');
		const r = await run(settingsActions.invite_user, ev('/settings?/invite_user', { username, display_name: 'Vera', email: 'vera@example.org' }, { user: admin }));
		const u = await query<{ id: number }>('SELECT id FROM users WHERE username = $1', [username]);
		userIds.push(u.rows[0].id);
		expect(r.result).toMatchObject({ ok: true, linkDialog: { kind: 'invite', username, email: 'vera@example.org' } });
		expect(String((r.result as { linkDialog: { link: string } }).linkDialog.link)).toMatch(/\/invite#t=[A-Za-z0-9_-]{43}$/);
	});
});

describe('Get started', () => {
	it('sends a viewer Home and binds every save to the account it was drawn for', async () => {
		const owner = await account();
		const viewer = { ...(await account('viewer')), role: 'viewer' as const };
		await expect(welcomeLoad({ locals: { user: viewer } } as never)).rejects.toMatchObject({ status: 303, location: '/' });
		const r = await run(welcomeActions.save_key, ev('/welcome?/save_key', { accountId: String(owner.id + 999), api_key: 'abc' }, { user: owner }));
		expect(r.result?.status).toBe(409);
		const ok = await run(welcomeActions.save_key, ev('/welcome?/save_key', { accountId: String(owner.id), api_key: 'abc' }, { user: owner }));
		expect(ok.result).toMatchObject({ step: 1 });
		expect((await query('SELECT 1 FROM user_ebird WHERE user_id = $1 AND api_key_enc IS NOT NULL', [owner.id])).rowCount).toBe(1);
	});

	it('a list already in still shows a failed or incomplete last sync (CODEX1 code #14)', async () => {
		const me = await account();
		await query(`INSERT INTO seen_species (user_id, species_code, source) VALUES ($1, 'amecro', 'csv_import')`, [me.id]);
		await query(
			`INSERT INTO user_ebird (user_id, life_list_status, life_list_error) VALUES ($1, 'error', 'eBird sign-in was refused')`,
			[me.id]
		);
		const failed = (await welcomeLoad({ locals: { user: me } } as never)) as Record<string, unknown>;
		expect(failed).toMatchObject({ lifeCount: 1, syncError: 'eBird sign-in was refused', syncPartial: null });
		await query(`UPDATE user_ebird SET life_list_status = 'partial', life_list_error = '3 names unmatched' WHERE user_id = $1`, [me.id]);
		const partial = (await welcomeLoad({ locals: { user: me } } as never)) as Record<string, unknown>;
		expect(partial).toMatchObject({ lifeCount: 1, syncError: null, syncPartial: '3 names unmatched' });
	});
});
