import { randomBytes } from 'node:crypto';
import { query } from '$lib/db';
import type { ThemeId } from '$lib/themes';

export const SESSION_COOKIE_NAME = 'birds_session';
export const SESSION_TTL_DAYS = 30;
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

function newToken(): string {
	return randomBytes(32).toString('base64url');
}

/**
 * `client`: insert inside the caller's transaction (td-4acf1a), so the session
 * exists only if the account change it belongs to commits. Set the cookie
 * only after that commit.
 */
export async function createSession(userId: number, client?: Queryable): Promise<string> {
	const id = newToken();
	const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
	const sql = `INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`;
	if (client) await client.query(sql, [id, userId, expiresAt]);
	else await query(sql, [id, userId, expiresAt]);
	return id;
}

/** A pg client or pool: anything with `query`. */
export interface Queryable {
	query: (text: string, values?: unknown[]) => Promise<unknown>;
}

export interface SessionUser {
	id: number;
	username: string;
	role: 'admin' | 'user' | 'viewer';
	display_name: string;
	/** The owner this account reads (null = self). See $server/access. */
	views_user_id: number | null;
	theme: ThemeId;
}

export async function validateSession(token: string): Promise<SessionUser | null> {
	const res = await query<{
		sid: string;
		expires_at: string;
		uid: number;
		username: string;
		role: string;
		display_name: string;
		views_user_id: number | null;
		theme: ThemeId;
	}>(
		`SELECT s.id AS sid, s.expires_at,
		        u.id AS uid, u.username, u.role, u.display_name, u.views_user_id, u.theme
		   FROM sessions s
		   JOIN users u ON u.id = s.user_id
		  WHERE s.id = $1`,
		[token]
	);

	const row = res.rows[0];
	if (!row) return null;

	if (new Date(row.expires_at).getTime() <= Date.now()) {
		await query('DELETE FROM sessions WHERE id = $1', [token]);
		return null;
	}

	// Sliding expiry
	const nextExpiry = new Date(Date.now() + SESSION_TTL_MS).toISOString();
	await query('UPDATE sessions SET expires_at = $1 WHERE id = $2', [nextExpiry, token]);

	return {
		id: row.uid,
		username: row.username,
		role: row.role as 'admin' | 'user' | 'viewer',
		display_name: row.display_name,
		views_user_id: row.views_user_id,
		theme: row.theme
	};
}

export async function destroySession(token: string): Promise<void> {
	await query('DELETE FROM sessions WHERE id = $1', [token]);
}
