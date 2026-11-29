/**
 * td-bb214e (CODEX1 code review round 8 F2; plan "Restricted rows in the
 * route data"): the /forecast/species load result for a county card with a
 * link-less (restricted) report. The row is there, cut down; none of the
 * record's private values appear anywhere in the page data.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadTestEnv, requireTestDb } from '$server/testing/test-env';
import { query } from '$lib/db';
import { load } from '../../../routes/forecast/species/+page.server';

loadTestEnv();
await requireTestDb(query);

const tag = randomUUID().replaceAll('-', '').slice(0, 8);
const SRC = `xs-${tag}`;
const R = 'NO-20';
/** A test-owned species, so no other source's card or shared taxonomy row matters (CODEX1 code review round 9 F2). */
const SPC = `xs${randomUUID().replaceAll('-', '').slice(0, 10)}`;
let uid = 0;
/** Cleanup touches only what this run created (CODEX1 code review round 10). */
let ownSrc = false;
let ownSpc = false;

async function clean() {
	if (ownSpc) await query(`DELETE FROM taxonomy_cache WHERE species_code = $1`, [SPC]);
	if (uid) await query(`DELETE FROM users WHERE id = $1`, [uid]);
	if (!ownSrc) return;
	for (const t of ['external_records', 'external_place_month_species', 'external_place_month_totals', 'external_places'])
		await query(`DELETE FROM ${t} WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_taxa WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_loads WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_sources WHERE id = $1`, [SRC]);
}

beforeAll(async () => {
	await query(`INSERT INTO taxonomy_cache (species_code, com_name, sci_name, category) VALUES ($1, 'Fixture duck', 'Fixtura anas', 'species')`, [SPC]);
	ownSpc = true;
	uid = (await query<{ id: number }>(`INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $1, 'x', 'user') RETURNING id`, [`xs-${tag}`])).rows[0].id;
	await query(
		`INSERT INTO external_sources (id, name, publisher, license, license_url, citation, attribution, record_semantics, homepage, covers_country, geo_scheme, window_months, store_observers)
		 VALUES ($1, 'Route test', 'T', 'CC0', 'https://example.org', 'c', 'a', 'reports', 'https://example.org', 'NO', 'TEST', 24, true)`,
		[SRC]
	);
	ownSrc = true;
	await query(`INSERT INTO external_region_map (source_id, upstream_key, region_code) VALUES ($1, 'T.20', $2)`, [SRC, R]);
	const load = (
		await query<{ id: string }>(
			`INSERT INTO external_loads (source_id, region_code, status, max_attempts, window_months, window_start, window_end, retrieved_at, finished_at, source_snapshot, pins_checked)
			 VALUES ($1, $2, 'done', 3, 24, '2024-10-01', '2026-09-30', '2026-10-23T08:00:00Z', '2026-10-23T08:30:00Z', '{"through": "2026-10-23"}'::jsonb, true) RETURNING id`,
			[SRC, R]
		)
	).rows[0].id;
	await query(
		`INSERT INTO external_places (source_id, region_code, place_key, name, level, parent_key, load_id) VALUES
		   ($1, $2, $2, 'Finnmark', 'region', NULL, $3), ($1, $2, $2 || ':Alta', 'Alta', 'subregion', $2, $3)`,
		[SRC, R, load]
	);
	await query(
		`INSERT INTO external_place_month_totals (source_id, region_code, place_key, month, reports, unkeyed, load_id)
		 SELECT $1, $2, $2, m, 10, 0, $3 FROM generate_series(1, 12) m`,
		[SRC, R, load]
	);
	await query(
		`INSERT INTO external_taxa (source_id, upstream_taxon_id, canonical_name, raw_name, rank, species_code, match_reason, load_id)
		 VALUES ($1, 'm', 'Fixtura anas', 'Fixtura anas', 'SPECIES', $3, 'scientific', $2)`,
		[SRC, load, SPC]
	);
	// One linked report, and one restricted report carrying private values that must never leave the server.
	await query(
		`INSERT INTO external_records (source_id, region_code, upstream_record_id, place_key, upstream_taxon_id, canonical_name,
		                               observed_on, count, locality, lat, lon, uncertainty_m, observers, behaviour, record_url, load_id) VALUES
		   ($1, $2, 'pub1', $2 || ':Alta', 'm', 'Fixtura anas', '2026-10-20', 2, 'Altaelva', 69.9, 23.3, 20, ARRAY['Public Person'], '{}', 'https://example.org/s/1', $3),
		   ($1, $2, 'SECRETID9', $2 || ':Alta', 'm', 'Fixtura anas', '2026-10-21', 3, 'SECRETLOC', 69.95, 23.35, 5, ARRAY['SECRETOBS'], '{}', NULL, $3)`,
		[SRC, R, load]
	);
});

afterAll(async () => {
	await clean();
	if (ownSrc) expect((await query(`SELECT 1 FROM external_sources WHERE id = $1`, [SRC])).rowCount).toBe(0);
	if (ownSpc) expect((await query(`SELECT 1 FROM taxonomy_cache WHERE species_code = $1`, [SPC])).rowCount).toBe(0);
});

/** Everything the page would serialize, with streamed promises resolved. */
async function settle(v: unknown): Promise<unknown> {
	if (v instanceof Promise) return settle(await v.catch(() => null));
	if (Array.isArray(v)) return Promise.all(v.map(settle));
	if (v && typeof v === 'object' && !(v instanceof Date)) {
		const out: Record<string, unknown> = {};
		for (const [k, x] of Object.entries(v)) out[k] = await settle(x);
		return out;
	}
	return v;
}

describe('/forecast/species page data with a restricted report (td-bb214e)', () => {
	it('lists the restricted row cut down, and no private value appears anywhere in the response', async () => {
		const url = new URL(`http://localhost/forecast/species?species=${SPC}&country=NO&region=${R}&month=6&latest=30`);
		const data = (await settle(await load({ locals: { scopeId: uid, user: { id: uid, role: 'user' } }, url } as never))) as Record<string, any>;
		const card = (data.externalCards ?? []).find((c: { source: { id: string } }) => c.source.id === SRC);
		expect(card).toBeTruthy();
		expect(data.latest).toBe('30');
		const restricted = card.latest.find((r: { restricted: boolean }) => r.restricted);
		expect(restricted).toMatchObject({ observedOn: '2026-10-21', count: 3, place: 'Alta', locality: null, lat: null, lon: null, url: null, observer: null, coarse: true, municipality: 'Alta' });
		const wire = JSON.stringify(data);
		for (const secret of ['SECRETID9', 'SECRETLOC', 'SECRETOBS']) expect(wire).not.toContain(secret);
		// The restricted record's precise point, compared as exact values on every row of every card.
		for (const c of data.externalCards ?? [])
			for (const r of c.latest) expect([r.lat, r.lon]).not.toEqual([69.95, 23.35]);
		// The linked report is there as usual.
		expect(wire).toContain('Altaelva');
	});
});
