import argon2 from 'argon2';
import { query } from '$lib/db';

const ARGON2_OPTS: argon2.Options & { raw?: false } = {
	type: argon2.argon2id,
	memoryCost: 19456,
	timeCost: 2,
	parallelism: 1
};

export async function hashPassword(password: string): Promise<string> {
	return argon2.hash(password, ARGON2_OPTS);
}

/** The verifier itself failed (not a wrong password): retry later, charge nothing. */
export class PasswordCheckError extends Error {
	constructor(cause: unknown) {
		super(`password check failed: ${cause instanceof Error ? cause.message : String(cause)}`);
		this.name = 'PasswordCheckError';
	}
}

// An argon2 PHC string. Anything else stored as a hash can never match.
const ARGON2_HASH = /^\$argon2(?:id|i|d)\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

/**
 * true or false for a right or wrong password. A stored value that isn't an
 * argon2 hash is simply false. A failure of the verifier on a well-formed
 * hash throws PasswordCheckError (td-4acf1a, CODEX1 re-review #10), so the
 * caller can answer "try again" instead of "wrong password" and charge no try.
 */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
	if (!ARGON2_HASH.test(hash)) return false;
	try {
		return await argon2.verify(hash, password);
	} catch (err) { // stale-safe: password verify; never under a claim; rethrown as a classified error
		throw new PasswordCheckError(err);
	}
}

export type UserRole = 'admin' | 'user' | 'viewer';

export interface DbUser {
	id: number;
	username: string;
	display_name: string;
	role: UserRole;
	password_hash: string;
	home_lat: number | null;
	home_lon: number | null;
	last_login_at: string | null;
}

let cachedOwnerId: number | null = null;

/** The single admin/owner whose data the app surfaces. Cached (never changes). */
export async function getOwnerId(): Promise<number> {
	if (cachedOwnerId != null) return cachedOwnerId;
	const r = await query<{ id: number }>(
		"SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1"
	);
	if (!r.rows[0]) throw new Error('No admin/owner user exists');
	cachedOwnerId = r.rows[0].id;
	return cachedOwnerId;
}

export async function findUserByUsername(username: string): Promise<DbUser | null> {
	const res = await query<DbUser>(
		`SELECT id, username, display_name, role, password_hash, home_lat, home_lon, last_login_at
		   FROM users WHERE username = $1`,
		[username]
	);
	return res.rows[0] ?? null;
}

export async function recordLogin(userId: number): Promise<void> {
	await query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [userId]);
}
