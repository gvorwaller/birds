/**
 * Getting an account's eBird side set up — the API key, the eBird sign-in
 * that syncs the life list, a CSV import — shared by Settings and the Get
 * started page (td-4acf1a). Each returns a plain outcome; the route turns it
 * into its own response.
 */
import { query } from '$lib/db';
import { encryptSecret } from '$server/crypto';
import { importLifeList, invalidateEbirdSession, parseLifeListCsv, partialImportNote } from '$server/ebird-account';
import { enqueueJob } from '$server/jobs';
import { dedupKeys } from '$server/job-policy';

export type SetupOutcome =
	| { ok: true; message: string; queued?: { jobId: number; deduped: boolean } }
	| { ok: false; status: number; error: string };

async function ensureRow(userId: number): Promise<void> {
	await query(`INSERT INTO user_ebird (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [userId]);
}

export async function saveApiKey(userId: number, raw: unknown): Promise<SetupOutcome> {
	const key = (typeof raw === 'string' ? raw : '').trim();
	if (!key) return { ok: false, status: 400, error: 'Enter an eBird API key (ebird.org/api/keygen).' };
	await ensureRow(userId);
	await query(`UPDATE user_ebird SET api_key_enc = $2, updated_at = NOW() WHERE user_id = $1`, [userId, encryptSecret(key)]);
	return { ok: true, message: 'eBird API key saved (encrypted).' };
}

export async function saveEbirdLogin(userId: number, rawUser: unknown, rawPassword: unknown): Promise<SetupOutcome> {
	const username = (typeof rawUser === 'string' ? rawUser : '').trim();
	const password = typeof rawPassword === 'string' ? rawPassword : '';
	if (!username || !password) return { ok: false, status: 400, error: 'Enter both the eBird username and password.' };
	await ensureRow(userId);
	await query(
		`UPDATE user_ebird SET login_username_enc = $2, login_password_enc = $3, updated_at = NOW() WHERE user_id = $1`,
		[userId, encryptSecret(username), encryptSecret(password)]
	);
	invalidateEbirdSession(userId);
	return { ok: true, message: 'eBird account credentials saved (encrypted).' };
}

export async function queueLifeListSync(userId: number): Promise<SetupOutcome> {
	const creds = await query<{ login_set: boolean }>(
		`SELECT (login_username_enc IS NOT NULL AND login_password_enc IS NOT NULL) AS login_set
		   FROM user_ebird WHERE user_id = $1`,
		[userId]
	);
	if (creds.rows[0]?.login_set !== true) return { ok: false, status: 400, error: 'Save your eBird sign-in first.' };
	const { jobId, deduped } = await enqueueJob({
		type: 'sync_lifelist',
		payload: {},
		dedupKey: dedupKeys.syncLifelist(userId),
		requestedBy: userId,
		label: 'Life list from eBird'
	});
	return {
		ok: true,
		message: deduped
			? 'A life-list sync is already queued — it runs in the background.'
			: 'Life-list sync queued — it runs in the background; your last synced list stays until it succeeds.',
		queued: { jobId, deduped }
	};
}

export async function importCsv(userId: number, file: unknown): Promise<SetupOutcome> {
	if (!(file instanceof File) || file.size === 0) return { ok: false, status: 400, error: 'Choose a CSV file exported from eBird.' };
	if (/\.zip$/i.test(file.name))
		return { ok: false, status: 400, error: 'That’s a .zip file. Unzip it first, then upload MyEBirdData.csv from inside it.' };
	try {
		const parsed = parseLifeListCsv(await file.text());
		const result = await importLifeList(userId, parsed, 'csv_import');
		const note = partialImportNote(result);
		return {
			ok: true,
			message: `CSV imported: ${result.matched} species (${result.unmatched.length} unmatched names).${note ? ` ${note}` : ''}`
		};
	} catch (err) { // stale-safe: a web request, never under a job claim; reports a bad CSV to the person
		return { ok: false, status: 400, error: `CSV import failed: ${err instanceof Error ? err.message : err}` };
	}
}
