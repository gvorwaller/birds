/**
 * Turning a region's rows into contract v1 chunks and a manifest
 * (td-eec7db Phase 2 rev B). Rows are checked with the app's own contract
 * validator before anything is sent, so a bad row fails here, not after
 * minutes of paging and half a load of chunks.
 */
import { createHash } from 'node:crypto';
import { SpoolIntegrityError } from './spool-io';
import {
	CHUNK_KINDS,
	MAX_ROWS_PER_CHUNK,
	canonicalJson,
	rowsDigest,
	validateChunkRows,
	type ChunkKind,
	type Manifest,
	type ManifestChunk
} from '$server/external-sources/contract';
import { CHUNK_TARGET_BYTES } from './limits';
import type { RegionPayload } from './aggregate';

export interface Chunk extends ManifestChunk {
	rowData: unknown[];
}

/** Split rows into chunks under the byte target and the row cap; ids are `<kind>-<n>`. */
export function chunkRows(kind: ChunkKind, rows: unknown[], targetBytes = CHUNK_TARGET_BYTES): Chunk[] {
	const out: Chunk[] = [];
	let current: unknown[] = [];
	let bytes = 0;
	const flush = () => {
		if (current.length === 0) return;
		out.push({ chunk_id: `${kind}-${out.length + 1}`, kind, rows: current.length, sha256: rowsDigest(current), rowData: current });
		current = [];
		bytes = 0;
	};
	for (const row of rows) {
		const size = Buffer.byteLength(JSON.stringify(row)) + 1;
		if (current.length > 0 && (bytes + size > targetBytes || current.length >= MAX_ROWS_PER_CHUNK)) flush();
		current.push(row);
		bytes += size;
	}
	flush();
	return out;
}

/** Every kind but records, which stream from the spool (sendRecordChunks). */
export const PAYLOAD_KINDS = CHUNK_KINDS.filter((k): k is Exclude<ChunkKind, 'records'> => k !== 'records');

export function buildChunks(region: string, payload: RegionPayload, storeObservers: boolean): Chunk[] {
	const chunks: Chunk[] = [];
	for (const kind of PAYLOAD_KINDS) {
		const rows = payload[kind] as unknown[];
		for (const c of chunkRows(kind, rows)) {
			// The source's own store_observers flag; the app checks its own flag again.
			validateChunkRows(kind, c.rowData, c.sha256, { region, storeObservers });
			chunks.push(c);
		}
	}
	return chunks;
}

export function filterFingerprint(filters: Record<string, unknown>): string {
	return createHash('sha256').update(canonicalJson(filters)).digest('hex');
}

/** Counts come from the chunks sent, records included. */
export function buildManifest(
	payload: RegionPayload,
	chunks: ManifestChunk[],
	m: Pick<Manifest, 'window_start' | 'window_end' | 'retrieved_at' | 'source_snapshot' | 'filter_fingerprint'>
): Manifest {
	const counts: Partial<Record<ChunkKind, number>> = {};
	for (const kind of CHUNK_KINDS) counts[kind] = chunks.filter((c) => c.kind === kind).reduce((a, c) => a + c.rows, 0);
	// td-bb214e: the records read back from the spool must be exactly the
	// records the aggregate sent to it. A short write that ended on a line
	// boundary would otherwise publish a county missing its newest reports.
	if (counts.records !== payload.stats.recordRows) {
		throw new SpoolIntegrityError(
			`${counts.records ?? 0} records were read back from the spool, but ${payload.stats.recordRows} were written`
		);
	}
	return {
		...m,
		chunks: chunks.map(({ chunk_id, kind, rows, sha256 }) => ({ chunk_id, kind, rows, sha256 })),
		counts,
		places: payload.places.map((p) => p.place_key),
		months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
	};
}
