/**
 * td-4acf1a Slice 2: account links against birds_test — personal invite and
 * reset links, group links, their races, and what birds_app may and may not
 * do to them.
 *
 * Fixture ownership: users `xa<run>…` (deleted by id; their links and
 * sessions cascade) and group links created here (deleted by exact id through
 * the test-only owner connection, since birds_app has no DELETE on them).
 * Snapshot accounts are never touched.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { loadTestEnv, requireTestDb } from '$server/testing/test-env';
import { withOwnerDb } from '$server/testing/owner-db';
import { query, withTransaction } from '$lib/db';
import { hashPassword } from '$server/auth';
import { PushError } from '$server/push';
import {
	AccountClash,
	cancelLink,
	createSignupLink,
	hashToken,
	inviteUser,
	issueLink,
	joinViaSignupLink,
	notifyJoin,
	personalLinkState,
	redeemLink,
	setPasswordByAdmin,
	signupLinkState
} from './account-links';

loadTestEnv();
await requireTestDb(query);

const RUN = randomUUID().replaceAll('-', '').slice(0, 8);
const userIds: number[] = [];
const groupIds: number[] = [];
let n = 0;
const uname = (tag: string) => `xa${RUN}${tag}${n++}`;

afterAll(async () => {
	if (userIds.length) await query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
	if (groupIds.length) await withOwnerDb((c) => c.query('DELETE FROM signup_links WHERE id = ANY($1::bigint[])', [groupIds]));
	const left = await query('SELECT 1 FROM users WHERE username LIKE $1', [`xa${RUN}%`]);
	expect(left.rowCount).toBe(0);
});

async function admin(): Promise<number> {
	const r = await query<{ id: number }>(
		`INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, 'XA admin', '!x', 'admin') RETURNING id`,
		[uname('adm')]
	);
	userIds.push(r.rows[0].id);
	return r.rows[0].id;
}
async function invited(actorId: number, email: string | null = null) {
	const l = await inviteUser({ actorId, username: uname('inv'), displayName: 'Invited Birder', email });
	userIds.push(l.userId);
	return l;
}
async function group(actorId: number, maxUses = 5, days = 30) {
	const g = await createSignupLink({ actorId, label: `XA ${RUN}`, maxUses, days });
	groupIds.push(g.id);
	return g;
}
async function join(token: string, over: Partial<{ username: string; email: string | null }> = {}) {
	const r = await joinViaSignupLink(token, {
		username: over.username ?? uname('j'),
		displayName: 'Joined Birder',
		email: over.email ?? null,
		passwordHash: PW_HASH
	});
	if (r.ok) userIds.push(r.userId);
	return r;
}
const PW_HASH = await hashPassword('a fine password');
const sessions = async (id: number) =>
	Number((await query<{ n: string }>('SELECT count(*) AS n FROM sessions WHERE user_id = $1', [id])).rows[0].n);
/** Holds `lockSql` in its own transaction while `during` runs, then commits. */
async function holding<T>(lockSql: string, args: unknown[], during: () => Promise<T>): Promise<T> {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	let locked!: () => void;
	const isLocked = new Promise<void>((r) => (locked = r));
	const tx = withTransaction(async (c) => {
		await c.query(lockSql, args);
		locked();
		await gate;
	});
	await isLocked;
	try {
		return await during();
	} finally {
		release();
		await tx;
	}
}
const backdate = (table: 'account_links' | 'signup_links', hash: string, sql: string) =>
	withOwnerDb((c) => c.query(`UPDATE ${table} SET created_at = now() - interval '40 days', expires_at = ${sql} WHERE token_hash = $1`, [hash]));

describe('personal links', () => {
	it('invites: a new ordinary account and a link stored only as its hash', async () => {
		const a = await admin();
		const l = await invited(a, 'Ann@Example.org');
		expect(l.purpose).toBe('invite');
		expect(l.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const row = await query(`SELECT role, account_origin, email, last_login_at FROM users WHERE id = $1`, [l.userId]);
		expect(row.rows[0]).toMatchObject({ role: 'user', account_origin: 'invite', email: 'Ann@Example.org', last_login_at: null });
		const stored = await query<{ token_hash: string }>('SELECT token_hash FROM account_links WHERE user_id = $1', [l.userId]);
		expect(stored.rows).toEqual([{ token_hash: hashToken(l.token) }]);
		expect(JSON.stringify(stored.rows)).not.toContain(l.token);
		expect(await personalLinkState(l.token)).toMatchObject({ state: 'ok', purpose: 'invite', username: l.username });
	});

	it('redeems once: sets the password, signs out elsewhere, signs in here', async () => {
		const a = await admin();
		const l = await invited(a);
		await query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [`xa-${RUN}-old`, l.userId]);
		const r = await redeemLink(l.token, PW_HASH);
		expect(r.ok).toBe(true);
		expect(await sessions(l.userId)).toBe(1);
		const u = await query('SELECT password_hash, last_login_at FROM users WHERE id = $1', [l.userId]);
		expect(u.rows[0].password_hash).toBe(PW_HASH);
		expect(u.rows[0].last_login_at).not.toBeNull();
		expect(await redeemLink(l.token, PW_HASH)).toEqual({ ok: false, state: 'used' });
		expect(await personalLinkState(l.token)).toEqual({ state: 'used' });
	});

	it('two redeems at once: exactly one wins', async () => {
		const a = await admin();
		const l = await invited(a);
		const rs = await Promise.all([redeemLink(l.token, PW_HASH), redeemLink(l.token, PW_HASH)]);
		expect(rs.filter((r) => r.ok)).toHaveLength(1);
		expect(await sessions(l.userId)).toBe(1);
	});

	it('refuses expired, cancelled and unknown links, changing nothing', async () => {
		const a = await admin();
		const l = await invited(a);
		await backdate('account_links', hashToken(l.token), `now() - interval '1 minute'`);
		expect(await redeemLink(l.token, PW_HASH)).toEqual({ ok: false, state: 'expired' });
		const l2 = await issueLink({ actorId: a, userId: l.userId });
		if (!('token' in l2)) throw new Error('expected a link');
		expect(l2.purpose).toBe('invite');
		expect(await cancelLink(l.userId)).toBe(true);
		expect(await redeemLink(l2.token, PW_HASH)).toEqual({ ok: false, state: 'cancelled' });
		// Cancel revokes only: nothing new was issued.
		const open = await query('SELECT 1 FROM account_links WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [l.userId]);
		expect(open.rowCount).toBe(0);
		expect(await redeemLink('A'.repeat(43), PW_HASH)).toEqual({ ok: false, state: 'invalid' });
		expect(await redeemLink('short', PW_HASH)).toEqual({ ok: false, state: 'invalid' });
		const u = await query('SELECT password_hash, last_login_at FROM users WHERE id = $1', [l.userId]);
		expect(u.rows[0].password_hash).not.toBe(PW_HASH);
		expect(u.rows[0].last_login_at).toBeNull();
	});

	it('a link that expires while its account is locked is refused (clock read after the lock)', async () => {
		const a = await admin();
		const l = await invited(a);
		await withOwnerDb((c) =>
			c.query(`UPDATE account_links SET expires_at = clock_timestamp() + interval '1 second' WHERE token_hash = $1`, [hashToken(l.token)])
		);
		let pending!: ReturnType<typeof redeemLink>;
		await holding('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [l.userId], async () => {
			pending = redeemLink(l.token, PW_HASH);
			await new Promise((r) => setTimeout(r, 1500));
		});
		expect(await pending).toEqual({ ok: false, state: 'expired' });
	});

	it('replacing a link revokes the old one; a signed-in account gets a reset link', async () => {
		const a = await admin();
		const l = await invited(a);
		const again = await issueLink({ actorId: a, userId: l.userId });
		expect(await personalLinkState(l.token)).toEqual({ state: 'cancelled' });
		if (!('token' in again)) throw new Error('expected a link');
		await redeemLink(again.token, PW_HASH);
		const reset = await issueLink({ actorId: a, userId: l.userId });
		expect(reset).toMatchObject({ purpose: 'reset' });
		// Issuing a reset signs nobody out.
		expect(await sessions(l.userId)).toBe(1);
	});

	it('two issues at once leave exactly one open link', async () => {
		const a = await admin();
		const l = await invited(a);
		await Promise.all([issueLink({ actorId: a, userId: l.userId }), issueLink({ actorId: a, userId: l.userId })]);
		const open = await query('SELECT 1 FROM account_links WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [l.userId]);
		expect(open.rowCount).toBe(1);
	});

	it('an admin setting a password by hand cancels open links and signs out everywhere', async () => {
		const a = await admin();
		const l = await invited(a);
		await query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [`xa-${RUN}-s2`, l.userId]);
		expect(await setPasswordByAdmin(l.userId, PW_HASH)).toBe(true);
		expect(await personalLinkState(l.token)).toEqual({ state: 'cancelled' });
		expect(await sessions(l.userId)).toBe(0);
	});

	it('no links for a family viewer account', async () => {
		const a = await admin();
		const v = await query<{ id: number }>(
			`INSERT INTO users (username, display_name, password_hash, role, views_user_id) VALUES ($1, 'XA viewer', '!x', 'viewer', $2) RETURNING id`,
			[uname('v'), a]
		);
		userIds.push(v.rows[0].id);
		expect(await issueLink({ actorId: a, userId: v.rows[0].id })).toEqual({ refused: 'viewer' });
	});

	it('an email or username already in use is refused with no account left behind', async () => {
		const a = await admin();
		const first = await invited(a, `dup-${RUN}@example.org`);
		await expect(
			inviteUser({ actorId: a, username: uname('d'), displayName: 'X', email: `DUP-${RUN}@example.org` })
		).rejects.toBeInstanceOf(AccountClash);
		await expect(
			inviteUser({ actorId: a, username: first.username, displayName: 'X', email: null })
		).rejects.toMatchObject({ field: 'username' });
	});
});

describe('group links', () => {
	it('makes an ordinary, signed-in account and takes one seat', async () => {
		const a = await admin();
		const g = await group(a, 3);
		expect(await signupLinkState(g.token)).toMatchObject({ state: 'ok', seatsLeft: 3 });
		const r = await join(g.token);
		if (!r.ok) throw new Error('join failed');
		const u = await query('SELECT role, account_origin, joined_via, last_login_at FROM users WHERE id = $1', [r.userId]);
		expect(u.rows[0]).toMatchObject({ role: 'user', account_origin: 'group', joined_via: String(g.id) });
		expect(u.rows[0].last_login_at).not.toBeNull();
		expect(await sessions(r.userId)).toBe(1);
		expect(await signupLinkState(g.token)).toMatchObject({ seatsLeft: 2 });
		// First sign-in recorded: the admin's row offers a reset, not an invite.
		expect(await issueLink({ actorId: a, userId: r.userId })).toMatchObject({ purpose: 'reset' });
	});

	it('the last seat goes to exactly one of two people joining at once', async () => {
		const a = await admin();
		const g = await group(a, 2);
		await join(g.token);
		const rs = await Promise.all([join(g.token), join(g.token)]);
		expect(rs.filter((r) => r.ok)).toHaveLength(1);
		expect(rs.find((r) => !r.ok)).toEqual({ ok: false, state: 'full' });
		const used = await query<{ used_count: number }>('SELECT used_count FROM signup_links WHERE id = $1', [g.id]);
		expect(used.rows[0].used_count).toBe(2);
	});

	it('a taken username or email gives the seat back, with no account or session left', async () => {
		const a = await admin();
		const g = await group(a, 3);
		const first = await join(g.token, { email: `g-${RUN}@example.org` });
		if (!first.ok) throw new Error('join failed');
		const taken = (await query<{ username: string }>('SELECT username FROM users WHERE id = $1', [first.userId])).rows[0].username;
		const before = await query('SELECT count(*)::int AS n FROM users WHERE username LIKE $1', [`xa${RUN}%`]);
		await expect(join(g.token, { username: taken })).rejects.toMatchObject({ field: 'username' });
		await expect(join(g.token, { email: `G-${RUN}@EXAMPLE.org` })).rejects.toMatchObject({ field: 'email' });
		const after = await query('SELECT count(*)::int AS n FROM users WHERE username LIKE $1', [`xa${RUN}%`]);
		expect(after.rows[0].n).toBe(before.rows[0].n);
		expect(await signupLinkState(g.token)).toMatchObject({ seatsLeft: 2 });
	});

	it('refuses cancelled, expired and unknown links', async () => {
		const a = await admin();
		const g = await group(a, 3);
		await withOwnerDb((c) => c.query(`UPDATE signup_links SET revoked_at = now() WHERE id = $1`, [g.id]));
		expect(await join(g.token)).toEqual({ ok: false, state: 'cancelled' });
		const g2 = await group(a, 3);
		await backdate('signup_links', hashToken(g2.token), `now() - interval '1 minute'`);
		expect(await join(g2.token)).toEqual({ ok: false, state: 'expired' });
		expect(await join('B'.repeat(43))).toEqual({ ok: false, state: 'invalid' });
	});

	it('a group link that expires while it is locked is refused', async () => {
		const a = await admin();
		const g = await group(a, 3);
		await withOwnerDb((c) =>
			c.query(`UPDATE signup_links SET expires_at = clock_timestamp() + interval '1 second' WHERE id = $1`, [g.id])
		);
		let pending!: ReturnType<typeof join>;
		await holding('SELECT 1 FROM signup_links WHERE id = $1 FOR UPDATE', [g.id], async () => {
			pending = join(g.token);
			await new Promise((r) => setTimeout(r, 1500));
		});
		expect(await pending).toEqual({ ok: false, state: 'expired' });
	});
});

describe('what birds_app may do to links', () => {
	it('can mark used or revoked, but never change a hash or an expiry, or delete', async () => {
		const a = await admin();
		const l = await invited(a);
		const g = await group(a, 2);
		const denied = async (sql: string, args: unknown[]) => {
			await expect(withTransaction((c) => c.query(sql, args))).rejects.toMatchObject({ code: '42501' });
		};
		await denied(`UPDATE account_links SET token_hash = $2 WHERE user_id = $1`, [l.userId, 'f'.repeat(64)]);
		await denied(`UPDATE account_links SET expires_at = now() + interval '9 days' WHERE user_id = $1`, [l.userId]);
		await denied(`DELETE FROM account_links WHERE user_id = $1`, [l.userId]);
		await denied(`UPDATE signup_links SET expires_at = now() + interval '9 days' WHERE id = $1`, [g.id]);
		await denied(`UPDATE signup_links SET max_uses = 200 WHERE id = $1`, [g.id]);
		await denied(`DELETE FROM signup_links WHERE id = $1`, [g.id]);
		await query(`UPDATE account_links SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`, [l.userId]);
	});

	it('deleting an account removes its links; deleting the issuer keeps their group link', async () => {
		const a = await admin();
		const l = await invited(a);
		const g = await group(a, 2);
		await query('DELETE FROM users WHERE id = $1', [l.userId]);
		expect((await query('SELECT 1 FROM account_links WHERE token_hash = $1', [hashToken(l.token)])).rowCount).toBe(0);
		await query('DELETE FROM users WHERE id = $1', [a]);
		const kept = await query<{ created_by: number | null }>('SELECT created_by FROM signup_links WHERE id = $1', [g.id]);
		expect(kept.rows).toEqual([{ created_by: null }]);
	});
});

describe('join notification', () => {
	it("goes to the issuer's devices only, and a failed push never throws", async () => {
		const a = await admin();
		const other = await admin();
		for (const [uid, tag] of [[a, 'a'], [other, 'b']] as const)
			await query(`INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES ($1, $2, 'p', 'k')`, [
				`https://fcm.googleapis.com/fcm/send/xa-${RUN}-${tag}`,
				uid
			]);
		const got: string[] = [];
		const sent = await notifyJoin({ userId: 0, label: 'Duval Audubon', createdBy: a, displayName: 'Ann' }, async (sub, msg) => {
			got.push(`${sub.endpoint}|${msg.body}`);
		});
		expect(sent).toBe(1);
		expect(got).toEqual([`https://fcm.googleapis.com/fcm/send/xa-${RUN}-a|Ann joined Birds via Duval Audubon`]);
		// A device that's gone is pruned; an error never escapes.
		const r = await notifyJoin({ userId: 0, label: 'X', createdBy: a, displayName: 'Bo' }, async () => {
			throw new PushError('gone', 410, true);
		});
		expect(r).toBe(0);
		expect((await query('SELECT 1 FROM push_subscriptions WHERE user_id = $1', [a])).rowCount).toBe(0);
		await query('DELETE FROM push_subscriptions WHERE user_id = ANY($1::int[])', [[a, other]]);
	});

	it('a device moved to an ordinary account during an earlier send is skipped (CODEX1 code #5)', async () => {
		const a = await admin();
		const plain = await admin();
		await query(`UPDATE users SET role = 'user' WHERE id = $1`, [plain]);
		const ep = (t: string) => `https://fcm.googleapis.com/fcm/send/xa-${RUN}-mv${t}`;
		for (const t of ['1', '2'])
			await query(`INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES ($1, $2, 'p', 'k')`, [ep(t), a]);
		const got: string[] = [];
		const sent = await notifyJoin({ userId: 0, label: 'G', createdBy: a, displayName: 'Cy' }, async (sub) => {
			got.push(sub.endpoint);
			// While the first send is in flight, the other device changes hands.
			const moving = sub.endpoint === ep('1') ? ep('2') : ep('1');
			await query('UPDATE push_subscriptions SET user_id = $2 WHERE endpoint = $1', [moving, plain]);
		});
		expect(sent).toBe(1);
		expect(got).toHaveLength(1);
		await query('DELETE FROM push_subscriptions WHERE user_id = ANY($1::int[])', [[a, plain]]);
	});
});
