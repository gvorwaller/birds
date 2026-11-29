/**
 * td-bb214e release 2: migration 0107 drops the 14-day latest-reports table
 * and its staging table (rows and all), and running it again is a
 * no-op. Reads the catalog only; no fixture rows.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadTestEnv, requireTestDb } from '$server/testing/test-env';
import { query } from '$lib/db';

loadTestEnv();
await requireTestDb(query);

const SQL = readFileSync(new URL('../../../../backend/db/migrations/0107_drop_recent_reports.sql', import.meta.url), 'utf8');

async function present(): Promise<string[]> {
	const r = await query<{ t: string }>(
		`SELECT t FROM unnest(ARRAY['external_recent_reports', 'external_stage_recent']) AS t WHERE to_regclass(t) IS NOT NULL`
	);
	return r.rows.map((x) => x.t);
}

describe('migration 0107', () => {
	it('leaves neither recent table, and reruns cleanly', async () => {
		expect(await present()).toEqual([]);
		await query(SQL);
		expect(await present()).toEqual([]);
		// The remaining staging tables and the load table are untouched.
		const kept = await query(`SELECT to_regclass('external_loads') AS l, to_regclass('external_stage_records') AS r`);
		expect(kept.rows[0]).toEqual({ l: 'external_loads', r: 'external_stage_records' });
	});

	it('keeps the old receipt kind allowed, for receipts already stored', async () => {
		const c = await query<{ def: string }>(
			`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
			  WHERE conrelid = 'external_load_chunks'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%recent%'`
		);
		expect(c.rowCount).toBe(1);
	});
});
