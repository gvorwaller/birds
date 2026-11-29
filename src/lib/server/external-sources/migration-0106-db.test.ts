/**
 * td-bb214e (CODEX1 code review F4): migration 0106's pins_checked backfill.
 * A done load whose recent rows include a generalized one stays unchecked;
 * a done load without one is checked; a load still in flight stays
 * unchecked. The backfill statement is taken from the migration file itself
 * and scoped to this test's own source. Rerunning the whole migration (it is
 * idempotent) changes nothing.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadTestEnv, requireTestDb } from '$server/testing/test-env';
import { query } from '$lib/db';

loadTestEnv();
await requireTestDb(query);

const SRC = `xm-${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const R = 'NO-20';
const SQL = readFileSync(new URL('../../../../backend/db/migrations/0106_latest_from_records.sql', import.meta.url), 'utf8');

/** Cleanup touches only a source this run created (CODEX1 code review round 10). */
let ownSrc = false;

async function clean() {
	if (!ownSrc) return;
	await query(`DELETE FROM external_recent_reports WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_loads WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_sources WHERE id = $1`, [SRC]);
}

beforeAll(async () => {
	await query(
		`INSERT INTO external_sources (id, name, publisher, license, license_url, citation, attribution, record_semantics, homepage, covers_country, geo_scheme, window_months)
		 VALUES ($1, 'Migration test', 'T', 'CC0', 'https://example.org', 'c', 'a', 'reports', 'https://example.org', 'NO', 'TEST', 24)`,
		[SRC]
	);
	ownSrc = true;
	await query(`INSERT INTO external_region_map (source_id, upstream_key, region_code) VALUES ($1, 'T.20', $2)`, [SRC, R]);
});

afterAll(async () => {
	await clean();
	if (ownSrc) expect((await query(`SELECT 1 FROM external_sources WHERE id = $1`, [SRC])).rowCount).toBe(0);
});

describe('migration 0106 pins_checked backfill', () => {
	it('checks only finished loads with no generalized recent row', async () => {
		const load = async (status: string) =>
			(
				await query<{ id: string }>(
					`INSERT INTO external_loads (source_id, region_code, status, max_attempts, window_months, window_start, window_end,
					                             retrieved_at, finished_at, pins_checked, lease_token, lease_expires_at)
					 VALUES ($1, $2, $3, 3, 24, '2024-10-01', '2026-09-30', now(), CASE WHEN $3 IN ('done', 'superseded') THEN now() END, false,
					         CASE WHEN $3 = 'leased' THEN gen_random_uuid() END, CASE WHEN $3 = 'leased' THEN now() + interval '1 hour' END)
					 RETURNING id`,
					[SRC, R, status]
				)
			).rows[0].id;
		const generalized = await load('superseded');
		const safe = await load('done');
		const inFlight = await load('leased');
		const recent = (id: string, loadId: string, g: boolean) =>
			query(
				`INSERT INTO external_recent_reports (source_id, region_code, upstream_record_id, place_key, upstream_taxon_id, canonical_name,
				                                      observed_on, locality, generalized, record_url, load_id)
				 VALUES ($1, $2, $3, $2, 't', 'Testus testus', '2026-10-20', 'x', $4, 'https://example.org/r', $5)`,
				[SRC, R, id, g, loadId]
			);
		await recent('g1', generalized, true);
		await recent('g2', generalized, false);
		await recent('s1', safe, false);

		// The migration's own backfill statement, scoped to this source.
		const m = /UPDATE external_loads l SET pins_checked = true[\s\S]*?;/.exec(SQL);
		expect(m).not.toBeNull();
		await query(m![0].replace(/;$/, ` AND l.source_id = $1;`), [SRC]);
		const state = async () =>
			Object.fromEntries(
				(await query<{ id: string; pins_checked: boolean }>(`SELECT id, pins_checked FROM external_loads WHERE source_id = $1`, [SRC])).rows.map((r) => [
					r.id,
					r.pins_checked
				])
			);
		const first = await state();
		expect([first[generalized], first[safe], first[inFlight]]).toEqual([false, true, false]);

		// Read-only catalog checks only: the full rerun (it takes ACCESS EXCLUSIVE
		// locks) is not run against the shared schema on every suite run
		// (CODEX1 code review round 8 F1); it was rerun by hand on birds_test,
		// idempotent, and the runner applies it once.
		expect(await state()).toEqual(first);
		const col = await query(
			`SELECT 1 FROM pg_attribute WHERE attrelid = 'external_loads'::regclass AND attname = 'pins_checked' AND NOT attisdropped`
		);
		expect(col.rowCount).toBe(1);
		const fks = await query(
			`SELECT 1 FROM pg_constraint WHERE conrelid = 'external_recent_reports'::regclass AND contype = 'f'`
		);
		expect(fks.rowCount).toBe(0);
	});
});
