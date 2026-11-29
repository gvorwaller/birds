/**
 * td-bb214e: the connectors' temporary record files never lose a record
 * silently and never leave a directory behind (CODEX1 plan rounds 37–42).
 */
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RecordRow } from '$server/external-sources/contract';
import { RecordSpool, type SpoolIo } from './spool';
import { SpoolIntegrityError, writeAll } from './spool-io';
import { buildManifest } from './payload';
import type { RegionPayload } from './aggregate';
import { MonthBuffer } from '../artportalen/fetch';
import type { CompactRecord } from './records';

let parent: string;
beforeEach(() => {
	parent = mkdtempSync(join(tmpdir(), 'birds-spool-test-'));
});
afterEach(() => {
	rmSync(parent, { recursive: true, force: true });
});

const row = (i: number): RecordRow =>
	({
		upstream_record_id: String(1000 + i),
		place_key: 'NO-18',
		upstream_taxon_id: '1',
		canonical_name: 'Anser anser',
		observed_on: '2026-05-01',
		count: 1,
		locality: 'SECRET-LOCALITY',
		lat: null,
		lon: null,
		uncertainty_m: null,
		observers: [],
		behaviour: [],
		activity: null,
		validation: null,
		notes: null,
		sex: null,
		photos: null,
		dataset: null,
		record_url: null,
		upstream_modified_at: null
	}) as RecordRow;

const real: SpoolIo = { open: (p) => openSync(p, 'w', 0o600), write: writeSync, close: closeSync };

async function drain(spool: RecordSpool): Promise<number> {
	let n = 0;
	for await (const c of spool.chunks(1 << 20)) n += c.rows;
	return n;
}

describe('writeAll', () => {
	it('retries a short write until every byte is written', () => {
		const got: Buffer[] = [];
		const half = ((_fd: number, buf: Buffer, off = 0, len = buf.length - off) => {
			const n = Math.max(1, Math.floor(len / 2));
			got.push(Buffer.from(buf.subarray(off, off + n)));
			return n;
		}) as unknown as typeof writeSync;
		writeAll(3, 'hello, record spool', half);
		expect(Buffer.concat(got).toString()).toBe('hello, record spool');
	});
	it('a write that makes no progress or fails is a SpoolIntegrityError without the data', () => {
		expect(() => writeAll(3, 'SECRET', (() => 0) as unknown as typeof writeSync)).toThrow(SpoolIntegrityError);
		const failing = (() => {
			throw Object.assign(new Error('disk full SECRET'), { code: 'ENOSPC' });
		}) as unknown as typeof writeSync;
		const e = (() => {
			try {
				writeAll(3, 'SECRET', failing);
			} catch (err) {
				return err as Error;
			}
		})()!;
		expect(e).toBeInstanceOf(SpoolIntegrityError);
		expect(e.message).toContain('ENOSPC');
		expect(e.message).not.toContain('SECRET');
	});
});

describe('RecordSpool', () => {
	it('a cut-off last line is a SpoolIntegrityError, never the line itself', async () => {
		// The write claims success but only part of the buffer reaches the file.
		const io: SpoolIo = {
			...real,
			write: ((fd: number, buf: Buffer, off = 0, len = buf.length - off) => {
				writeSync(fd, buf, off, len - 20);
				return len;
			}) as unknown as typeof writeSync
		};
		const spool = new RecordSpool(parent, io);
		for (let i = 0; i < 3; i++) spool.write(row(i));
		const e = await drain(spool).catch((err) => err as Error);
		expect(e).toBeInstanceOf(SpoolIntegrityError);
		expect((e as Error).message).not.toContain('SECRET-LOCALITY');
		spool.close();
	});

	it('a lost whole-line tail is caught by the manifest builder count', async () => {
		let last = '';
		const io: SpoolIo = {
			...real,
			write: ((fd: number, buf: Buffer, off = 0, len = buf.length - off) => {
				const text = buf.subarray(off, off + len).toString();
				const lines = text.split('\n').filter(Boolean);
				last = lines.at(-1)!;
				writeSync(fd, lines.slice(0, -1).map((l) => `${l}\n`).join(''));
				return len;
			}) as unknown as typeof writeSync
		};
		const spool = new RecordSpool(parent, io);
		for (let i = 0; i < 3; i++) spool.write(row(i));
		const sent: { chunk_id: string; kind: 'records'; rows: number; sha256: string }[] = [];
		for await (const c of spool.chunks(1 << 20)) sent.push({ chunk_id: c.chunk_id, kind: 'records', rows: c.rows, sha256: c.sha256 });
		expect(last).toContain('1002');
		const payload = { places: [{ place_key: 'NO-18' }], stats: { recordRows: 3 } } as unknown as RegionPayload;
		expect(() =>
			buildManifest(payload, sent, { window_start: '2025-10-01', window_end: '2026-09-30', retrieved_at: 'x', source_snapshot: {}, filter_fingerprint: '0' })
		).toThrow(SpoolIntegrityError);
		spool.close();
	});

	it('a close error on an open fd still removes the directory', () => {
		const io: SpoolIo = {
			...real,
			close: ((fd: number) => {
				closeSync(fd);
				throw Object.assign(new Error('EIO'), { code: 'EIO' });
			}) as typeof closeSync
		};
		const spool = new RecordSpool(parent, io);
		expect(readdirSync(parent)).toHaveLength(1);
		expect(() => spool.close()).toThrow();
		expect(readdirSync(parent)).toHaveLength(0);
		// Closing again is safe: the fd was detached first.
		expect(() => spool.close()).not.toThrow();
	});

	it('a failed reopen leaves no stale fd for the final close', () => {
		let opens = 0;
		const closed: number[] = [];
		const io: SpoolIo = {
			open: (p) => {
				if (++opens === 2) throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
				return openSync(p, 'w', 0o600);
			},
			write: writeSync,
			close: ((fd: number) => {
				closed.push(fd);
				closeSync(fd);
			}) as typeof closeSync
		};
		const spool = new RecordSpool(parent, io);
		expect(() => spool.reset()).toThrow(SpoolIntegrityError);
		expect(spool.fd).toBeNull();
		spool.close();
		expect(closed).toHaveLength(1);
		expect(readdirSync(parent)).toHaveLength(0);
	});

	it('a failed open in the constructor leaves no directory behind', () => {
		const io: SpoolIo = {
			...real,
			open: () => {
				throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
			}
		};
		expect(() => new RecordSpool(parent, io)).toThrow(SpoolIntegrityError);
		expect(readdirSync(parent)).toHaveLength(0);
	});

	it('a missing temp folder is a SpoolIntegrityError without the path (CODEX1 code review F2)', () => {
		const missing = join(parent, 'not-there');
		let e: Error | null = null;
		try {
			new RecordSpool(missing);
		} catch (err) {
			e = err as Error;
		}
		expect(e).toBeInstanceOf(SpoolIntegrityError);
		expect(e!.message).toContain('ENOENT');
		expect(e!.message).not.toContain(missing);
	});

	it('writes and reads back every record when nothing goes wrong', async () => {
		const spool = new RecordSpool(parent);
		for (let i = 0; i < 5; i++) spool.write(row(i));
		expect(await drain(spool)).toBe(5);
		spool.close();
		expect(readdirSync(parent)).toHaveLength(0);
	});
});

describe("Sweden's month buffer", () => {
	const rec = (i: number) => ({ id: String(i), date: '2026-05-01', locality: 'SECRET' }) as unknown as CompactRecord;
	it('refuses a month whose records do not all come back', async () => {
		const io: SpoolIo = {
			...real,
			write: ((fd: number, buf: Buffer, off = 0, len = buf.length - off) => {
				const lines = buf.subarray(off, off + len).toString().split('\n').filter(Boolean);
				writeSync(fd, lines.slice(0, -1).map((l) => `${l}\n`).join(''));
				return len;
			}) as unknown as typeof writeSync
		};
		const b = new MonthBuffer(parent, io);
		for (let i = 0; i < 3; i++) b.add(rec(i));
		const read: CompactRecord[] = [];
		const e = await (async () => {
			for await (const r of b.records()) read.push(r);
		})().catch((err) => err as Error);
		expect(e).toBeInstanceOf(SpoolIntegrityError);
		expect(read).toHaveLength(2);
		b.close();
		expect(readdirSync(parent)).toHaveLength(0);
	});
	it('a failed open in the constructor leaves no directory behind', () => {
		expect(
			() =>
				new MonthBuffer(parent, {
					...real,
					open: () => {
						throw new Error('nope');
					}
				})
		).toThrow(SpoolIntegrityError);
		expect(existsSync(parent) && readdirSync(parent)).toHaveLength(0);
	});
});
