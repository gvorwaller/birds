/**
 * Get started (td-4acf1a): the first-run checklist — eBird API key, life
 * list, home area — for an ordinary account or an admin. Viewers never see
 * it (their data is the owner's). Its forms post HERE, to actions that call
 * the same server functions as Settings, so a no-JS submit comes back to
 * /welcome#step-N either way (GROK2 #10). Every action is bound to the
 * account the page was drawn for (`accountId`), so a form left open across
 * an account switch can't save to the wrong account (CODEX1 #12).
 */
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { query } from '$lib/db';
import { importCsv, queueLifeListSync, saveApiKey, saveEbirdLogin } from '$server/ebird-setup';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) throw redirect(303, '/login?returnTo=%2Fwelcome');
	if (locals.user.role === 'viewer') throw redirect(303, '/');
	const userId = locals.user.id;
	const [eb, life, sync, home] = await Promise.all([
		query<{ api_key_set: boolean; login_set: boolean; status: string | null; error: string | null; synced_at: Date | null }>(
			`SELECT api_key_enc IS NOT NULL AS api_key_set,
			        (login_username_enc IS NOT NULL AND login_password_enc IS NOT NULL) AS login_set,
			        life_list_status AS status, life_list_error AS error, life_list_synced_at AS synced_at
			   FROM user_ebird WHERE user_id = $1`,
			[userId]
		),
		query<{ n: string }>('SELECT count(*) AS n FROM seen_species WHERE user_id = $1', [userId]),
		query<{ id: string }>(
			`SELECT id FROM jobs WHERE requested_by = $1 AND type = 'sync_lifelist' AND status IN ('pending', 'running')
			  ORDER BY id DESC LIMIT 1`,
			[userId]
		),
		query<{ home_label: string | null; home_lat: number | null }>('SELECT home_label, home_lat FROM users WHERE id = $1', [userId])
	]);
	const e = eb.rows[0];
	return {
		accountId: userId,
		displayName: locals.user.display_name,
		hasKey: e?.api_key_set ?? false,
		loginSet: e?.login_set ?? false,
		lifeCount: Number(life.rows[0]?.n ?? 0),
		syncJobId: sync.rows[0] ? Number(sync.rows[0].id) : null,
		// Kept apart from the count (CODEX1 code #14): a list already in can still
		// have a failed or incomplete last sync, and the page says so beside it.
		syncError: e?.status === 'error' ? (e.error ?? 'The last sync failed.') : null,
		syncPartial: e?.status === 'partial' ? (e.error ?? 'Some names didn’t match.') : null,
		homeSet: home.rows[0]?.home_lat != null,
		homeLabel: home.rows[0]?.home_label ?? null
	};
};

async function bound(locals: App.Locals, form: FormData, step: number) {
	if (!locals.user || locals.user.role === 'viewer') return fail(403, { step, error: 'Not available for this account.' });
	if (form.get('accountId') !== String(locals.user.id))
		return fail(409, { step, error: 'Your account changed. Reload this page before saving.' });
	return null;
}

export const actions: Actions = {
	save_key: async ({ locals, request }) => {
		const form = await request.formData();
		const refused = await bound(locals, form, 1);
		if (refused) return refused;
		const r = await saveApiKey(locals.user!.id, form.get('api_key'));
		return r.ok ? { step: 1, message: 'Key saved.' } : fail(r.status, { step: 1, error: r.error });
	},

	// Saving the eBird sign-in starts the sync at once (AGY4 #6): one action,
	// not two clicks.
	save_login: async ({ locals, request }) => {
		const form = await request.formData();
		const refused = await bound(locals, form, 2);
		if (refused) return refused;
		const saved = await saveEbirdLogin(locals.user!.id, form.get('ebird_username'), form.get('ebird_password'));
		if (!saved.ok) return fail(saved.status, { step: 2, error: saved.error });
		const q = await queueLifeListSync(locals.user!.id);
		if (!q.ok) return fail(q.status, { step: 2, error: q.error });
		return { step: 2, message: 'Syncing your life list… you can carry on to step 3.', queued: q.queued };
	},

	sync_again: async ({ locals, request }) => {
		const form = await request.formData();
		const refused = await bound(locals, form, 2);
		if (refused) return refused;
		const q = await queueLifeListSync(locals.user!.id);
		return q.ok ? { step: 2, message: 'Syncing your life list…', queued: q.queued } : fail(q.status, { step: 2, error: q.error });
	},

	import_csv: async ({ locals, request }) => {
		const form = await request.formData();
		const refused = await bound(locals, form, 2);
		if (refused) return refused;
		const r = await importCsv(locals.user!.id, form.get('csv'));
		return r.ok ? { step: 2, message: r.message } : fail(r.status, { step: 2, error: r.error });
	}
};
