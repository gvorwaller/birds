/**
 * Account links (td-4acf1a): group links that let people make their own
 * account, and personal links that set a first password (invite) or a new
 * one (reset). Plan: docs/2026-11-29-accounts-for-outside-birders-plan-CC.md.
 *
 * A link's token is 32 random bytes, base64url (43 characters). Only its
 * sha256 is stored; the token is shown to the admin once and then lives only
 * in the message they send. It travels in the URL fragment (`/join#t=…`), so
 * it never reaches a server log; the server sees it only in POST bodies.
 *
 * Serialisation:
 *   - personal links: every step locks the target user row first, then the
 *     link rows (issue, replace, cancel, redeem, an admin's manual password);
 *   - group links: the link row is locked FOR UPDATE before its seats and
 *     expiry are read, and the seat is taken in the same transaction as the
 *     account. Expiry is compared with clock_timestamp(), read in a statement
 *     AFTER the one that took the lock (a FOR UPDATE select computes its
 *     columns before waiting), never with now(), fixed at transaction start.
 * A username or email clash throws out of withTransaction, so the seat, the
 * account and the session all roll back together.
 */
import { createHash, randomBytes } from 'node:crypto';
import { env } from '$env/dynamic/private';
import { query, withTransaction } from '$lib/db';
import { hashPassword } from '$server/auth';
import { createSession } from '$server/session';
import { PushError, sendWebPush, type PushMessage, type PushSubscriptionRow } from '$server/push';

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const INVITE_DAYS = 30;
export const RESET_DAYS = 3;
export const USERNAME_RE = /^[a-z0-9_]{3,32}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function newToken(): { token: string; hash: string } {
	const token = randomBytes(32).toString('base64url');
	return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function publicOrigin(): string {
	return (env.BIRDS_PUBLIC_ORIGIN ?? 'https://birds.gaylon.photos').replace(/\/+$/, '');
}

/** The link a person taps: the token rides in the fragment, never the path. */
export function linkUrl(kind: 'join' | 'invite', token: string): string {
	return `${publicOrigin()}/${kind}#t=${token}`;
}

/** What's wrong with a proposed password, or null. */
export function passwordProblem(password: string, confirm: string): string | null {
	if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
	if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
	if (password !== confirm) return "The two passwords don't match.";
	return null;
}

/** A clean, optional email: trimmed, empty → null; throws nothing. */
export function cleanEmail(raw: unknown): { ok: true; email: string | null } | { ok: false } {
	const e = (typeof raw === 'string' ? raw : '').trim();
	if (!e) return { ok: true, email: null };
	return e.length <= 254 && EMAIL_RE.test(e) ? { ok: true, email: e } : { ok: false };
}

/** A password nobody knows: an invited account can't be signed into until the link is used. */
async function unknowableHash(): Promise<string> {
	return hashPassword(randomBytes(32).toString('base64url'));
}

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/** Maps a unique violation on users to the field it concerns, or rethrows. */
export class AccountClash extends Error {
	constructor(readonly field: 'username' | 'email') {
		super(field === 'username' ? 'That username is taken.' : 'That email is already used by another account.');
	}
}
function clash(err: unknown): never {
	const e = err as { code?: string; constraint?: string };
	if (e?.code === '23505') {
		if (e.constraint === 'users_email_lower_key') throw new AccountClash('email');
		if (e.constraint === 'users_username_key') throw new AccountClash('username');
	}
	throw err;
}

// ── Personal links ──────────────────────────────────────────────────────────

export type Purpose = 'invite' | 'reset';

export interface IssuedLink {
	userId: number;
	purpose: Purpose;
	token: string;
	expiresAt: string;
	username: string;
	displayName: string;
	email: string | null;
}

/** Revokes any open link of a (locked) user, expired ones included. */
async function revokeOpen(c: Client, userId: number): Promise<number> {
	const r = await c.query(
		`UPDATE account_links SET revoked_at = clock_timestamp()
		  WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
		[userId]
	);
	return r.rowCount ?? 0;
}

async function insertLink(c: Client, userId: number, purpose: Purpose, actorId: number): Promise<{ token: string; expiresAt: string }> {
	const { token, hash } = newToken();
	const days = purpose === 'invite' ? INVITE_DAYS : RESET_DAYS;
	const r = await c.query(
		`INSERT INTO account_links (user_id, purpose, token_hash, expires_at, created_by)
		 VALUES ($1, $2, $3, clock_timestamp() + make_interval(days => $4), $5)
		 RETURNING expires_at`,
		[userId, purpose, hash, days, actorId]
	);
	return { token, expiresAt: (r.rows[0].expires_at as Date).toISOString() };
}

/**
 * "Invite someone": a new ordinary account with a password nobody knows, and
 * its invite link, in one transaction.
 */
export async function inviteUser(opts: {
	actorId: number;
	username: string;
	displayName: string;
	email: string | null;
}): Promise<IssuedLink> {
	const pending = await unknowableHash();
	try {
		return await withTransaction(async (c) => {
			const u = await c.query(
				`INSERT INTO users (username, display_name, password_hash, role, email, account_origin)
				 VALUES ($1, $2, $3, 'user', $4, 'invite') RETURNING id`,
				[opts.username, opts.displayName, pending, opts.email]
			);
			const userId = u.rows[0].id as number;
			const link = await insertLink(c, userId, 'invite', opts.actorId);
			return { userId, purpose: 'invite' as const, ...link, username: opts.username, displayName: opts.displayName, email: opts.email };
		});
	} catch (err) { // stale-safe: a web request, never under a job claim; maps a username/email clash, rethrows the rest
		clash(err);
	}
}

export type LinkRefusal = 'not_found' | 'viewer';

/**
 * New invite link / Reset password link / Replace … link: the purpose follows
 * the account — never signed in gets an invite, anyone else a reset. Viewers
 * (family accounts) get none; their password is set by hand.
 */
export async function issueLink(opts: { actorId: number; userId: number }): Promise<IssuedLink | { refused: LinkRefusal }> {
	return withTransaction(async (c) => {
		const u = await c.query(
			`SELECT id, username, display_name, role, email, last_login_at FROM users WHERE id = $1 FOR UPDATE`,
			[opts.userId]
		);
		const row = u.rows[0];
		if (!row) return { refused: 'not_found' as const };
		if (row.role === 'viewer') return { refused: 'viewer' as const };
		const purpose: Purpose = row.last_login_at ? 'reset' : 'invite';
		await revokeOpen(c, opts.userId);
		const link = await insertLink(c, opts.userId, purpose, opts.actorId);
		return { userId: opts.userId, purpose, ...link, username: row.username, displayName: row.display_name, email: row.email };
	});
}

/** Cancel link: revoke only. True when an open link was cancelled. */
export async function cancelLink(userId: number): Promise<boolean> {
	return withTransaction(async (c) => {
		const u = await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
		if (!u.rowCount) return false;
		return (await revokeOpen(c, userId)) > 0;
	});
}

/** An admin set the password by hand: open links go, and every session signs out. */
export async function setPasswordByAdmin(userId: number, passwordHash: string): Promise<boolean> {
	return withTransaction(async (c) => {
		const u = await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
		if (!u.rowCount) return false;
		await c.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, passwordHash]);
		await revokeOpen(c, userId);
		await c.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
		return true;
	});
}

export type LinkState =
	| { state: 'ok'; purpose: Purpose; username: string; displayName: string; expiresAt: string }
	| { state: 'expired' | 'used' | 'cancelled' | 'invalid' };

function personalState(row: { used_at: Date | null; revoked_at: Date | null; expired: boolean } | undefined) {
	if (!row) return 'invalid' as const;
	if (row.used_at) return 'used' as const;
	if (row.revoked_at) return 'cancelled' as const;
	if (row.expired) return 'expired' as const;
	return null;
}

/** For the page's ?/check: what a personal link is, read-only. */
export async function personalLinkState(token: string): Promise<LinkState> {
	if (!TOKEN_RE.test(token)) return { state: 'invalid' };
	const r = await query<{
		purpose: Purpose;
		used_at: Date | null;
		revoked_at: Date | null;
		expired: boolean;
		expires_at: Date;
		username: string;
		display_name: string;
	}>(
		`SELECT l.purpose, l.used_at, l.revoked_at, l.expires_at <= clock_timestamp() AS expired, l.expires_at,
		        u.username, u.display_name
		   FROM account_links l JOIN users u ON u.id = l.user_id
		  WHERE l.token_hash = $1`,
		[hashToken(token)]
	);
	const row = r.rows[0];
	const bad = personalState(row);
	if (bad) return { state: bad };
	return { state: 'ok', purpose: row.purpose, username: row.username, displayName: row.display_name, expiresAt: row.expires_at.toISOString() };
}

/**
 * Use a personal link: set the password, sign out everywhere else, sign in
 * here. The purpose and the account come from the stored link only.
 */
export async function redeemLink(
	token: string,
	passwordHash: string
): Promise<{ ok: true; userId: number; sessionId: string } | { ok: false; state: 'expired' | 'used' | 'cancelled' | 'invalid' }> {
	if (!TOKEN_RE.test(token)) return { ok: false, state: 'invalid' };
	const hash = hashToken(token);
	return withTransaction(async (c) => {
		const found = await c.query('SELECT user_id FROM account_links WHERE token_hash = $1', [hash]);
		if (!found.rowCount) return { ok: false as const, state: 'invalid' as const };
		const userId = found.rows[0].user_id as number;
		await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
		// Lock, then read the clock in its own statement (see joinViaSignupLink).
		await c.query('SELECT 1 FROM account_links WHERE token_hash = $1 FOR UPDATE', [hash]);
		const link = await c.query(
			`SELECT id, used_at, revoked_at, expires_at <= clock_timestamp() AS expired
			   FROM account_links WHERE token_hash = $1`,
			[hash]
		);
		const bad = personalState(link.rows[0]);
		if (bad) return { ok: false as const, state: bad };
		const used = await c.query(
			`UPDATE account_links SET used_at = clock_timestamp()
			  WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
			[link.rows[0].id]
		);
		if (used.rowCount !== 1) return { ok: false as const, state: 'used' as const };
		await c.query('UPDATE users SET password_hash = $2, last_login_at = now() WHERE id = $1', [userId, passwordHash]);
		await c.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
		const sessionId = await createSession(userId, c);
		return { ok: true as const, userId, sessionId };
	});
}

// ── Group links ─────────────────────────────────────────────────────────────

export interface SignupLinkRow {
	id: number;
	label: string;
	maxUses: number;
	usedCount: number;
	expiresAt: string;
	revokedAt: string | null;
	createdAt: string;
	createdByName: string | null;
	/** open: can still be used now. */
	open: boolean;
}

export async function createSignupLink(opts: {
	actorId: number;
	label: string;
	maxUses: number;
	days: number;
}): Promise<{ id: number; token: string; expiresAt: string; label: string; maxUses: number }> {
	const { token, hash } = newToken();
	const r = await query<{ id: string; expires_at: Date }>(
		`INSERT INTO signup_links (token_hash, label, max_uses, expires_at, created_by)
		 VALUES ($1, $2, $3, clock_timestamp() + make_interval(days => $4), $5)
		 RETURNING id, expires_at`,
		[hash, opts.label, opts.maxUses, opts.days, opts.actorId]
	);
	return { id: Number(r.rows[0].id), token, expiresAt: r.rows[0].expires_at.toISOString(), label: opts.label, maxUses: opts.maxUses };
}

export async function cancelSignupLink(id: number): Promise<boolean> {
	const r = await query(
		`UPDATE signup_links SET revoked_at = clock_timestamp() WHERE id = $1 AND revoked_at IS NULL`,
		[id]
	);
	return (r.rowCount ?? 0) > 0;
}

export async function listSignupLinks(): Promise<SignupLinkRow[]> {
	const r = await query<{
		id: string;
		label: string;
		max_uses: number;
		used_count: number;
		expires_at: Date;
		revoked_at: Date | null;
		created_at: Date;
		created_by_name: string | null;
		open: boolean;
	}>(
		`SELECT s.id, s.label, s.max_uses, s.used_count, s.expires_at, s.revoked_at, s.created_at,
		        u.display_name AS created_by_name,
		        (s.revoked_at IS NULL AND s.expires_at > clock_timestamp() AND s.used_count < s.max_uses) AS open
		   FROM signup_links s LEFT JOIN users u ON u.id = s.created_by
		  ORDER BY s.created_at DESC, s.id DESC`
	);
	return r.rows.map((x) => ({
		id: Number(x.id),
		label: x.label,
		maxUses: x.max_uses,
		usedCount: x.used_count,
		expiresAt: x.expires_at.toISOString(),
		revokedAt: x.revoked_at?.toISOString() ?? null,
		createdAt: x.created_at.toISOString(),
		createdByName: x.created_by_name,
		open: x.open
	}));
}

export type GroupState =
	| { state: 'ok'; label: string; expiresAt: string; seatsLeft: number }
	/** The group's name, size and date, so the page can say which link is full or when it expired. */
	| { state: 'expired' | 'full' | 'cancelled'; label: string; expiresAt: string; seats: number }
	| { state: 'invalid' };

function groupState(row: { revoked_at: Date | null; expired: boolean; used_count: number; max_uses: number } | undefined) {
	if (!row) return 'invalid' as const;
	if (row.revoked_at) return 'cancelled' as const;
	if (row.expired) return 'expired' as const;
	if (row.used_count >= row.max_uses) return 'full' as const;
	return null;
}

export async function signupLinkState(token: string): Promise<GroupState> {
	if (!TOKEN_RE.test(token)) return { state: 'invalid' };
	const r = await query<{ label: string; revoked_at: Date | null; expired: boolean; used_count: number; max_uses: number; expires_at: Date }>(
		`SELECT label, revoked_at, expires_at <= clock_timestamp() AS expired, used_count, max_uses, expires_at
		   FROM signup_links WHERE token_hash = $1`,
		[hashToken(token)]
	);
	const row = r.rows[0];
	const bad = groupState(row);
	if (bad === 'invalid') return { state: 'invalid' };
	if (bad) return { state: bad, label: row.label, expiresAt: row.expires_at.toISOString(), seats: row.max_uses };
	return { state: 'ok', label: row.label, expiresAt: row.expires_at.toISOString(), seatsLeft: row.max_uses - row.used_count };
}

/**
 * Make an account through a group link: take a seat, create the account
 * (role user, signed in now) and its session, all or nothing.
 */
export async function joinViaSignupLink(
	token: string,
	account: { username: string; displayName: string; email: string | null; passwordHash: string }
): Promise<
	| { ok: true; userId: number; sessionId: string; linkId: number; label: string; createdBy: number | null }
	| { ok: false; state: 'expired' | 'full' | 'cancelled' | 'invalid' }
> {
	if (!TOKEN_RE.test(token)) return { ok: false, state: 'invalid' };
	try {
		return await withTransaction(async (c) => {
			// Lock first, then read the clock in a separate statement: a FOR UPDATE
			// select computes its columns before it waits for the lock, so a
			// clock_timestamp() there would be read too early.
			const locked = await c.query('SELECT id FROM signup_links WHERE token_hash = $1 FOR UPDATE', [hashToken(token)]);
			if (!locked.rowCount) return { ok: false as const, state: 'invalid' as const };
			const l = await c.query(
				`SELECT id, label, created_by, revoked_at, used_count, max_uses, expires_at <= clock_timestamp() AS expired
				   FROM signup_links WHERE id = $1`,
				[locked.rows[0].id]
			);
			const link = l.rows[0];
			const bad = groupState(link);
			if (bad) return { ok: false as const, state: bad };
			await c.query('UPDATE signup_links SET used_count = used_count + 1 WHERE id = $1', [link.id]);
			const u = await c.query(
				`INSERT INTO users (username, display_name, password_hash, role, email, account_origin, joined_via, last_login_at)
				 VALUES ($1, $2, $3, 'user', $4, 'group', $5, now()) RETURNING id`,
				[account.username, account.displayName, account.passwordHash, account.email, link.id]
			);
			const userId = u.rows[0].id as number;
			const sessionId = await createSession(userId, c);
			return { ok: true as const, userId, sessionId, linkId: Number(link.id), label: link.label as string, createdBy: link.created_by as number | null };
		});
	} catch (err) { // stale-safe: a web request, never under a job claim; maps a username/email clash, rethrows the rest
		clash(err);
	}
}

/**
 * After a committed join: tell the link's issuer (else the first admin) on
 * their devices. Best effort; a failure is logged and never changes the join.
 */
export async function notifyJoin(
	j: { userId: number; label: string; createdBy: number | null; displayName: string },
	send: (sub: PushSubscriptionRow, msg: PushMessage) => Promise<void> = sendWebPush
): Promise<number> {
	try {
		// The issuer if still an admin, else the first admin.
		const who = await query<{ id: number }>(
			`SELECT id FROM users WHERE role = 'admin'
			  ORDER BY (id IS NOT DISTINCT FROM $1::int) DESC, id LIMIT 1`,
			[j.createdBy]
		);
		const adminId = who.rows[0]?.id;
		if (!adminId) return 0;
		const msg: PushMessage = {
			title: 'New Birds account',
			body: `${j.displayName} joined Birds via ${j.label}`,
			url: `${publicOrigin()}/settings?tab=users`,
			tag: 'birds-join'
		};
		// Read the devices now, just before sending: one moved to another account
		// meanwhile isn't this admin's any more.
		const subs = await query<PushSubscriptionRow & { user_id: number }>(
			`SELECT p.endpoint, p.p256dh, p.auth, p.user_id FROM push_subscriptions p
			   JOIN users u ON u.id = p.user_id AND u.role = 'admin'
			  WHERE p.user_id = $1`,
			[adminId]
		);
		let sent = 0;
		for (const sub of subs.rows) {
			// Recheck just before each send (CODEX1 code #5): a device that moved
			// to another account, was re-keyed, or whose owner stopped being an
			// admin while an earlier send was pending is skipped.
			const still = await query(
				`SELECT 1 FROM push_subscriptions p JOIN users u ON u.id = p.user_id
				  WHERE p.endpoint = $1 AND p.user_id = $2 AND p.p256dh = $3 AND p.auth = $4 AND u.role = 'admin'`,
				[sub.endpoint, sub.user_id, sub.p256dh, sub.auth]
			);
			if (!still.rowCount) continue;
			try {
				await send(sub, msg);
				sent++;
			} catch (err) { // stale-safe: best-effort notification after a committed join
				if (err instanceof PushError && err.gone) {
					await query(
						'DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2 AND p256dh = $3 AND auth = $4',
						[sub.endpoint, sub.user_id, sub.p256dh, sub.auth]
					);
				} else console.warn(`[account-links] join notification failed: ${err instanceof Error ? err.message : err}`);
			}
		}
		return sent;
	} catch (err) { // stale-safe: the join already committed; a notification problem must not surface
		console.warn(`[account-links] join notification skipped: ${err instanceof Error ? err.message : err}`);
		return 0;
	}
}
