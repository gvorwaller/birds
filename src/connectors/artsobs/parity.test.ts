/**
 * Norway payload parity (td-99eebf, plan [C1-7]): the Sweden work moves the
 * Norway connector's generic parts into src/connectors/shared/. This pins the
 * exact chunks, records and manifest fingerprint the Norway connector builds
 * from the frozen Nordland fixture, as computed BEFORE that move, so any
 * change to what Norway sends fails here.
 *
 * td-bb214e: the pinned chunk and manifest hashes were derived offline from
 * the pre-change code's output (ffcb9d3) on the same runner basis, with only
 * the retired 'recent' chunk, its counts key and the recent_* diagnostics
 * removed (scratch probe, not regenerated from the new code). The records
 * digest and the filter fingerprint are unchanged.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { rowsDigest, type RecordRow } from '$server/external-sources/contract';
import { CountyAggregate } from './aggregate';
import { buildChunks, buildManifest, filterFingerprint } from './payload';
import { compactRecord } from './records';
import { CHUNK_TARGET_BYTES } from './config';
import { RecordSpool } from './spool';
import { WINDOW, nordlandRecords } from './fixtures/scenario';

/**
 * td-bb214e: built on the runner's basis: the aggregate chunks plus the
 * record chunks streamed from the spool, so the manifest's records count
 * matches what the aggregate wrote (buildManifest checks it).
 */
async function norwayPayloadDigest(): Promise<{ chunks: string; records: string; manifest: string; fingerprint: string }> {
	const records: RecordRow[] = [];
	const spool = new RecordSpool();
	try {
		const agg = new CountyAggregate('NO-18', WINDOW, (row) => {
			records.push(row);
			spool.write(row);
		});
		for (const raw of nordlandRecords()) {
			if ((raw as { __county?: number }).__county === 19) continue;
			const c = compactRecord(raw);
			if (c !== 'undated') agg.add(c);
		}
		const payload = agg.payload();
		const chunks = buildChunks('NO-18', payload);
		const sent = chunks.map(({ chunk_id, kind, rows, sha256 }) => ({ chunk_id, kind, rows, sha256 }));
		for await (const c of spool.chunks(CHUNK_TARGET_BYTES)) sent.push({ chunk_id: c.chunk_id, kind: c.kind, rows: c.rows, sha256: c.sha256 });
		const filters = { api: 'artskart-publicapi-v1', collection: 'so2-birds', taxon_group: 8, county: 18 };
		const fingerprint = filterFingerprint({ ...filters, window_start: WINDOW.start, window_end: WINDOW.end, placement: 'artskart-municipality/v2' });
		const manifest = buildManifest(payload, sent, {
			window_start: WINDOW.start,
			window_end: WINDOW.end,
			retrieved_at: '2026-10-23T12:00:00.000Z',
			source_snapshot: { ...filters, through: WINDOW.through },
			filter_fingerprint: fingerprint
		});
		const h = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
		return { chunks: h(sent), records: rowsDigest(records), manifest: h(manifest), fingerprint };
	} finally {
		spool.close();
	}
}

describe('Norway payload parity (frozen Nordland fixture)', () => {
	it('builds exactly the chunks, records and manifest it built before the shared-core move', async () => {
		expect(await norwayPayloadDigest()).toEqual(PINNED);
	});
});

const PINNED = {
	chunks: '7073078f4dba9c27cdd1e6bebc23c087283ed4148d8d8f4ee1a439f294d5697b',
	records: '03214fa8a9c7a76377920ea14c96f96cff4daedce354e886ae8f82ba6221fc3d',
	manifest: '7d11569c95000c4d25b03eb185650d61903830e49a641b0445129b11a7830208',
	fingerprint: '298e46bb3a653fd333bc4db6421eacd97f823f2a3d18f817de022aafa462e95c'
};
