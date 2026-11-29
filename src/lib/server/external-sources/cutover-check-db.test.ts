/**
 * td-bb214e (CODEX1 code review F5): the cutover gate's read-only SQL
 * (scripts/sql/td-bb214e-cutover-*.sql), run on owned fixtures: a clean
 * county, a short cell, a generalized and a missing recent row, a
 * cross-county reclassification reported as facts, and a queued load whose
 * insert straddles the baseline.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadTestEnv, requireTestDb } from '$server/testing/test-env';
import { query } from '$lib/db';
import { CLOSED_FOR_LOADING } from './lifecycle';

loadTestEnv();
await requireTestDb(query);

const sql = (name: string) => readFileSync(new URL(`../../../../scripts/sql/td-bb214e-cutover-${name}.sql`, import.meta.url), 'utf8');
/**
 * The production query, global as shipped, filtered in SQL to this test's own
 * source so PostgreSQL pushes the predicate down (CODEX1 code review round 4 F3).
 */
const ownRows = async (name: 'coverage' | 'reclassified') => {
	const body = sql(name).replace(/--.*$/gm, '').trim().replace(/;\s*$/, '');
	return (await query<Record<string, unknown>>(`SELECT * FROM (${body}) q WHERE q.source_id = $1`, [SRC])).rows;
};
const SRC = `xc-${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const A = 'NO-19';
const B = 'NO-20';
const C = 'NO-18';

/** Cleanup touches only a source this run created (CODEX1 code review round 10). */
let ownSrc = false;

async function clean() {
	if (!ownSrc) return;
	for (const t of ['external_recent_reports', 'external_records', 'external_place_month_totals', 'external_taxon_month', 'external_places'])
		await query(`DELETE FROM ${t} WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_taxa WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_loads WHERE source_id = $1`, [SRC]);
	await query(`DELETE FROM external_sources WHERE id = $1`, [SRC]);
}

async function publishCounty(region: string): Promise<string> {
	const load = (
		await query<{ id: string }>(
			`INSERT INTO external_loads (source_id, region_code, status, max_attempts, window_months, window_start, window_end,
			                             retrieved_at, finished_at, source_snapshot, pins_checked)
			 VALUES ($1, $2, 'done', 3, 24, '2024-10-01', '2026-09-30', '2026-10-23T08:00:00Z', '2026-10-23T08:30:00Z',
			         '{"through": "2026-10-23"}'::jsonb, true) RETURNING id`,
			[SRC, region]
		)
	).rows[0].id;
	await query(`INSERT INTO external_places (source_id, region_code, place_key, name, level, parent_key, load_id) VALUES ($1, $2, $2, $2, 'region', NULL, $3)`, [
		SRC,
		region,
		load
	]);
	await query(
		`INSERT INTO external_place_month_totals (source_id, region_code, place_key, month, reports, unkeyed, load_id)
		 SELECT $1, $2, $2, m, CASE WHEN m = 6 THEN 2 ELSE 0 END, 0, $3 FROM generate_series(1, 12) m`,
		[SRC, region, load]
	);
	await query(
		`INSERT INTO external_taxon_month (source_id, region_code, place_key, upstream_taxon_id, month, canonical_name, raw_name, reports, load_id)
		 VALUES ($1, $2, $2, 'p', 6, 'Pairus pairus', 'Pairus pairus', 2, $3)`,
		[SRC, region, load]
	);
	return load;
}

const rec = (region: string, id: string, load: string, day = '2026-06-10') =>
	query(
		`INSERT INTO external_records (source_id, region_code, upstream_record_id, place_key, upstream_taxon_id, canonical_name,
		                               observed_on, count, observers, behaviour, record_url, load_id)
		 VALUES ($1, $2, $3, $2, 'p', 'Pairus pairus', $4, 1, '{}', '{}', 'https://example.org/' || $3, $5)`,
		[SRC, region, id, day, load]
	);
const recent = (region: string, id: string, load: string, g = false, day = '2026-06-10', species = 'xcspecies') =>
	query(
		`INSERT INTO external_recent_reports (source_id, region_code, upstream_record_id, place_key, upstream_taxon_id, canonical_name,
		                                      species_code, observed_on, count, locality, generalized, record_url, load_id)
		 VALUES ($1, $2, $3, $2, 'p', 'Pairus pairus', $6, $4, 1, $2, $5, 'https://example.org/' || $3, $7)`,
		[SRC, region, id, day, g, species, load]
	);

let loadA = '';
let loadB = '';
beforeAll(async () => {
	await query(
		`INSERT INTO external_sources (id, name, publisher, license, license_url, citation, attribution, record_semantics, homepage, covers_country, geo_scheme, window_months)
		 VALUES ($1, 'Cutover test', 'T', 'CC0', 'https://example.org', 'c', 'a', 'reports', 'https://example.org', 'NO', 'TEST', 24)`,
		[SRC]
	);
	ownSrc = true;
	await query(`INSERT INTO external_region_map (source_id, upstream_key, region_code) VALUES ($1, 'T.19', $2), ($1, 'T.20', $3), ($1, 'T.18', $4)`, [SRC, A, B, C]);
	loadA = await publishCounty(A);
	loadB = await publishCounty(B);
	await query(
		`INSERT INTO external_taxa (source_id, upstream_taxon_id, canonical_name, raw_name, rank, species_code, match_reason, load_id)
		 VALUES ($1, 'p', 'Pairus pairus', 'Pairus pairus', 'SPECIES', 'xcspecies', 'scientific', $2)`,
		[SRC, loadA]
	);
	// A: both June reports have records; its recent row matches. B: one record short.
	await rec(A, 'a1', loadA);
	await rec(A, 'a2', loadA);
	await recent(A, 'a1', loadA);
	await rec(B, 'b1', loadB);
	await recent(B, 'b9', loadB, true);
});

afterAll(async () => {
	await clean();
	if (ownSrc) expect((await query(`SELECT 1 FROM external_sources WHERE id = $1`, [SRC])).rowCount).toBe(0);
});

describe('cutover gate SQL (td-bb214e)', () => {
	it('reports a clean county as zeros and a short one with its counts', async () => {
		const rows = (await ownRows('coverage'));
		const a = rows.find((r) => r.region_code === A)!;
		const b = rows.find((r) => r.region_code === B)!;
		expect(a).toMatchObject({
			coverage: 'through',
			pins_checked: true,
			records: '2',
			foreign_load_records: '0',
			records_outside_coverage: '0',
			short_cells: '0',
			short_county_months: '0',
			municipal_over_county: '0',
			municipal_cells_over_county: '0',
			generalized_recent: '0',
			recent_missing: '0',
			recent_differing: '0'
		});
		// One June report without its record, a generalized recent row, and a recent row with no record.
		expect(b).toMatchObject({ short_cells: '1', short_county_months: '1', generalized_recent: '1', recent_missing: '1', recent_differing: '0' });
	});

	it('catches a changed locality, a record from an older load, and a municipal cell with no county cell (CODEX1 code review round 2)', async () => {
		const row = async () => (await ownRows('coverage')).find((r) => r.region_code === A)!;
		// The displayed locality differs from the recent row's.
		await query(`UPDATE external_records SET locality = 'Elsewhere' WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC]);
		try {
			expect(await row()).toMatchObject({ recent_missing: '0', recent_differing: '1' });
		} finally {
			await query(`UPDATE external_records SET locality = NULL WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC]);
		}
		// A record of an older load is never evidence: the cell is then short and the recent row missing.
		await query(`UPDATE external_records SET load_id = $2 WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC, loadB]);
		try {
			expect(await row()).toMatchObject({ records: '1', foreign_load_records: '1', short_cells: '1', recent_missing: '1' });
		} finally {
			await query(`UPDATE external_records SET load_id = $2 WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC, loadA]);
		}
		// A municipal report of a pair the county never counts.
		await query(
			`INSERT INTO external_places (source_id, region_code, place_key, name, level, parent_key, load_id) VALUES ($1, $2, $2 || ':M', 'M', 'subregion', $2, $3)`,
			[SRC, A, loadA]
		);
		await query(
			`INSERT INTO external_taxon_month (source_id, region_code, place_key, upstream_taxon_id, month, canonical_name, raw_name, reports, load_id)
			 VALUES ($1, $2, $2 || ':M', 'q', 6, 'Quux quux', 'Quux quux', 1, $3)`,
			[SRC, A, loadA]
		);
		try {
			expect(await row()).toMatchObject({ municipal_cells_over_county: '1', municipal_over_county: '0' });
		} finally {
			await query(`DELETE FROM external_taxon_month WHERE source_id = $1 AND place_key = $2`, [SRC, `${A}:M`]);
			await query(`DELETE FROM external_places WHERE source_id = $1 AND place_key = $2`, [SRC, `${A}:M`]);
		}
	});

	it('classifies an invalid coverage as unverifiable, with no date-range count', async () => {
		await query(`UPDATE external_loads SET source_snapshot = '{"through": "2026-02-31"}'::jsonb WHERE id = $1`, [loadB]);
		try {
			const b = (await ownRows('coverage')).find((r) => r.region_code === B)!;
			expect(b).toMatchObject({ coverage: 'invalid', records_outside_coverage: null });
		} finally {
			await query(`UPDATE external_loads SET source_snapshot = '{"through": "2026-10-23"}'::jsonb WHERE id = $1`, [loadB]);
		}
	});

	it('classifies a JSON-null through as omitted, on the earlier UTC day, and counts records past it (CODEX1 code review round 13 F1)', async () => {
		// Retrieved 00:01 UTC on Oct 23, finished 23:59 UTC on Oct 22: the coverage ends Oct 22.
		await query(
			`UPDATE external_loads SET source_snapshot = '{"through": null}'::jsonb,
			        retrieved_at = '2026-10-23T00:01:00Z', finished_at = '2026-10-22T23:59:00Z' WHERE id = $1`,
			[loadA]
		);
		await rec(A, 'late1', loadA, '2026-10-23');
		try {
			const a = (await ownRows('coverage')).find((r) => r.region_code === A)!;
			expect(a).toMatchObject({ coverage: 'omitted', records_outside_coverage: '1' });
			// node-pg returns a DATE as local midnight: compare its local date parts.
			const end = a.coverage_end as Date;
			expect([end.getFullYear(), end.getMonth() + 1, end.getDate()]).toEqual([2026, 10, 22]);
		} finally {
			await query(`DELETE FROM external_records WHERE source_id = $1 AND upstream_record_id = 'late1'`, [SRC]);
			await query(
				`UPDATE external_loads SET source_snapshot = '{"through": "2026-10-23"}'::jsonb,
				        retrieved_at = '2026-10-23T08:00:00Z', finished_at = '2026-10-23T08:30:00Z' WHERE id = $1`,
				[loadA]
			);
		}
	});

	it("reports another county's reclassification as facts, never as missing records", async () => {
		// B's load republishes the shared pair as OTHER (no species): A's recent row still names the species.
		await query(`UPDATE external_taxa SET rank = 'OTHER', species_code = NULL, match_reason = 'not_species', load_id = $2 WHERE source_id = $1`, [SRC, loadB]);
		try {
			const facts = (await ownRows('reclassified'));
			expect(facts).toEqual([
				expect.objectContaining({ region_code: A, recent_species: 'xcspecies', now_species: null, now_rank: 'OTHER', last_published_by_county: B, recent_rows: '1' })
			]);
			const a = (await ownRows('coverage')).find((r) => r.region_code === A)!;
			// A's records are all present; only the species-rank month count shows the change.
			expect(a).toMatchObject({ recent_missing: '0', recent_differing: '0', short_cells: '0', short_county_months: '1' });
		} finally {
			await query(`UPDATE external_taxa SET rank = 'SPECIES', species_code = 'xcspecies', match_reason = 'scientific', load_id = $2 WHERE source_id = $1`, [SRC, loadA]);
		}
	});

	it('names only the last publisher, never a cause, when a third county republishes the same rank (CODEX1 code review round 5 F3)', async () => {
		const loadC = await publishCounty(C);
		try {
			// B changes the pair to OTHER; C then republishes it unchanged as OTHER.
			await query(`UPDATE external_taxa SET rank = 'OTHER', species_code = NULL, match_reason = 'not_species', load_id = $2 WHERE source_id = $1`, [SRC, loadB]);
			expect((await ownRows('reclassified')).map((r) => r.last_published_by_county)).toEqual([B]);
			await query(`UPDATE external_taxa SET load_id = $2 WHERE source_id = $1`, [SRC, loadC]);
			const facts = await ownRows('reclassified');
			// The fact names C as the last publisher; nothing in it says who changed the rank.
			expect(facts).toEqual([expect.objectContaining({ region_code: A, now_rank: 'OTHER', last_published_by_county: C })]);
			expect(Object.keys(facts[0])).not.toContain('changed_by');
			const a = (await ownRows('coverage')).find((r) => r.region_code === A)!;
			expect(a).toMatchObject({ recent_missing: '0', recent_differing: '0' });
		} finally {
			await query(`UPDATE external_taxa SET rank = 'SPECIES', species_code = 'xcspecies', match_reason = 'scientific', load_id = $2 WHERE source_id = $1`, [SRC, loadA]);
			for (const t of ['external_records', 'external_place_month_totals', 'external_taxon_month', 'external_places'])
				await query(`DELETE FROM ${t} WHERE source_id = $1 AND region_code = $2`, [SRC, C]);
			await query(`DELETE FROM external_loads WHERE id = $1`, [loadC]);
		}
	});

	it('never reports a reclassification from a foreign-load record or another pair (CODEX1 code review round 3 F2)', async () => {
		const facts = async () => (await ownRows('reclassified'));
		await query(`UPDATE external_taxa SET species_code = NULL, rank = 'OTHER', match_reason = 'not_species' WHERE source_id = $1`, [SRC]);
		try {
			// The recent row's only matching record belongs to another load: missing, not reclassified.
			await query(`UPDATE external_records SET load_id = $2 WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC, loadB]);
			try {
				expect(await facts()).toEqual([]);
				const a = (await ownRows('coverage')).find((r) => r.region_code === A)!;
				expect(a).toMatchObject({ recent_missing: '1' });
			} finally {
				await query(`UPDATE external_records SET load_id = $2 WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC, loadA]);
			}
			// The record names another pair than the recent row: differing, not reclassified.
			await query(
				`INSERT INTO external_taxa (source_id, upstream_taxon_id, canonical_name, raw_name, rank, species_code, match_reason, load_id)
				 VALUES ($1, 'p2', 'Pairus secundus', 'Pairus secundus', 'SPECIES', NULL, 'no_match', $2)`,
				[SRC, loadA]
			);
			await query(`UPDATE external_records SET upstream_taxon_id = 'p2', canonical_name = 'Pairus secundus' WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC]);
			try {
				expect(await facts()).toEqual([]);
				const a = (await ownRows('coverage')).find((r) => r.region_code === A)!;
				expect(a).toMatchObject({ recent_missing: '0', recent_differing: '1' });
			} finally {
				await query(`UPDATE external_records SET upstream_taxon_id = 'p', canonical_name = 'Pairus pairus' WHERE source_id = $1 AND upstream_record_id = 'a1'`, [SRC]);
				await query(`DELETE FROM external_taxa WHERE source_id = $1 AND upstream_taxon_id = 'p2'`, [SRC]);
			}
		} finally {
			await query(`UPDATE external_taxa SET species_code = 'xcspecies', rank = 'SPECIES', match_reason = 'scientific', load_id = $2 WHERE source_id = $1`, [SRC, loadA]);
		}
	});

	it('follows a queued load whose insert straddles the baseline, and leaves older terminal loads out', async () => {
		const old = (
			await query<{ id: string }>(`INSERT INTO external_loads (source_id, region_code, status, max_attempts, window_months, error, finished_at) VALUES ($1, $2, 'failed', 3, 24, 'old', now()) RETURNING id`, [SRC, A])
		).rows[0].id;
		const c = new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE, user: process.env.PGUSER, password: process.env.PGPASSWORD });
		await c.connect();
		try {
			await c.query('BEGIN');
			const straddle = (
				await c.query<{ id: string }>(`INSERT INTO external_loads (source_id, region_code, status, max_attempts, window_months) VALUES ($1, $2, 'queued', 3, 24) RETURNING id`, [SRC, A])
			).rows[0].id;
			// The baseline, in its own snapshot, cannot see the open insert.
			const statements = sql('baseline').replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
			const base = await (async () => {
				const b = new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE, user: process.env.PGUSER, password: process.env.PGPASSWORD });
				await b.connect();
				try {
					const out: { id: string; status: string }[][] = [];
					for (const s of statements) out.push((await b.query(s)).rows ?? []);
					return out[2];
				} finally {
					await b.end();
				}
			})();
			expect(base.some((r) => r.id === straddle)).toBe(false);
			expect(base.some((r) => r.id === old)).toBe(true);
			await c.query('COMMIT');
			const all = base.map((r) => r.id);
			const open = base.filter((r) => ['queued', 'leased', 'staging'].includes(r.status)).map((r) => r.id);
			const follow = (await query<{ id: string; status: string }>(sql('follow'), [all, open])).rows;
			expect(follow.find((r) => r.id === straddle)?.status).toBe('queued');
			// A load that appeared after the baseline and already failed is followed, with its stored reason
			// (e.g. its county closed before any connector checked in).
			const closed = (
				await query<{ id: string }>(
					`INSERT INTO external_loads (source_id, region_code, status, max_attempts, window_months, error, finished_at)
					 VALUES ($1, $2, 'failed', 3, 24, $3, now()) RETURNING id`,
					[SRC, B, CLOSED_FOR_LOADING]
				)
			).rows[0].id;
			const withFailed = (await query<Record<string, unknown>>(sql('follow'), [all, open])).rows.find((r) => r.id === closed)!;
			expect(withFailed).toMatchObject({ status: 'failed', error: CLOSED_FOR_LOADING, queued_blocker: null, finished_by: null });
			// The source has no connector token in this fixture: the queued load is blocked, and says so.
			expect(follow.find((r) => r.id === straddle)).toMatchObject({ queued_blocker: 'no usable connector', usable_tokens: '0', source_active: true });
			const tok = (await query<{ id: string }>(
				`INSERT INTO external_connectors (source_id, label, token_sha256) VALUES ($1, 'cutover-test', sha256(gen_random_uuid()::text::bytea)) RETURNING id`,
				[SRC]
			)).rows[0].id;
			try {
				const withToken = (await query<Record<string, unknown>>(sql('follow'), [all, open])).rows.find((r) => r.id === straddle)!;
				expect(withToken).toMatchObject({ queued_blocker: null, usable_tokens: '1' });
				await query(`UPDATE external_connectors SET revoked_at = now() WHERE id = $1`, [tok]);
				const revoked = (await query<Record<string, unknown>>(sql('follow'), [all, open])).rows.find((r) => r.id === straddle)!;
				expect(revoked).toMatchObject({ queued_blocker: 'no usable connector', usable_tokens: '0' });
			} finally {
				await query(`DELETE FROM external_connectors WHERE id = $1`, [tok]);
			}
			expect(follow.some((r) => r.id === old)).toBe(false);
			// Already superseded at the first look: published, then replaced; its counts tell who finished it.
			await query(
				`UPDATE external_loads SET status = 'superseded', finished_at = now(), result = '{"counts": {"records": 4, "places": 1}}'::jsonb WHERE id = $1`,
				[straddle]
			);
			const again = (await query<{ id: string; status: string; finished_by: string; counts: Record<string, number> }>(sql('follow'), [all, open])).rows;
			expect(again.find((r) => r.id === straddle)).toMatchObject({ status: 'superseded', finished_by: 'release 1', counts: { records: 4 } });
			await query(`UPDATE external_loads SET result = '{"counts": {"records": 0, "recent": 2}}'::jsonb WHERE id = $1`, [straddle]);
			const legacy = (await query<{ id: string; finished_by: string }>(sql('follow'), [all, open])).rows;
			expect(legacy.find((r) => r.id === straddle)?.finished_by).toBe('old app');
			// No attribution without its evidence; an explicit records: 0 is release 1 (CODEX1 code review round 9 F1).
			for (const [result, expected] of [
				['{}', null],
				['{"counts": {}}', null],
				['{"counts": {"places": 1}}', null],
				['{"counts": {"records": 0}}', 'release 1']
			] as const) {
				await query(`UPDATE external_loads SET result = $2::jsonb WHERE id = $1`, [straddle, result]);
				const r = (await query<{ id: string; finished_by: string | null }>(sql('follow'), [all, open])).rows.find((x) => x.id === straddle)!;
				expect(r.finished_by).toBe(expected);
			}
		} finally {
			await c.end();
		}
	});
});
