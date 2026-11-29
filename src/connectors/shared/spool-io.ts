/**
 * td-bb214e: disk I/O for the connectors' temporary record files (the
 * shared record spool, Sweden's month buffer). A failure before /finish is a
 * SpoolIntegrityError: both runners send it as a retryable failure, so the
 * load is tried again and the published county stays as it was. Its reason
 * never carries record contents.
 */
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs';

export class SpoolIntegrityError extends Error {
	readonly retryable = true;
	constructor(reason: string) {
		super(`record spool: ${reason}`);
		this.name = 'SpoolIntegrityError';
	}
}

function describe(err: unknown): string {
	const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
	return code || (err instanceof Error ? err.name : 'error');
}

/** Writes every byte of `text`, or throws a SpoolIntegrityError (a short write is retried). */
export function writeAll(fd: number, text: string, write: typeof writeSync = writeSync): void {
	const buf = Buffer.from(text, 'utf8');
	let off = 0;
	while (off < buf.length) {
		let n: number;
		try {
			n = write(fd, buf, off, buf.length - off);
		} catch (err) {
			throw new SpoolIntegrityError(`write failed (${describe(err)})`);
		}
		if (!(n > 0)) throw new SpoolIntegrityError('write made no progress');
		off += n;
	}
}

/**
 * The fd holder pattern: the field is cleared BEFORE the descriptor is
 * closed, so a failed close (or a failed reopen after it) never leaves a
 * stale number that a later close could use on an unrelated file.
 */
export interface FdHolder {
	fd: number | null;
}

export function detachAndClose(h: FdHolder, close: typeof closeSync = closeSync): void {
	const fd = h.fd;
	h.fd = null;
	if (fd !== null) close(fd);
}

/** A temporary directory with one open file in it; the directory is removed if the open fails. */
export function openTempFile(
	parent: string,
	prefix: string,
	name: string,
	open: (path: string) => number = (path) => openSync(path, 'w', 0o600)
): { dir: string; file: string; fd: number } {
	let dir: string;
	try {
		dir = mkdtempSync(`${parent}/${prefix}`);
	} catch (err) {
		// CODEX1 code review F2: a missing or full temp folder is retryable too,
		// and its reason never carries a local path.
		throw new SpoolIntegrityError(`temporary folder failed (${describe(err)})`);
	}
	const file = `${dir}/${name}`;
	try {
		return { dir, file, fd: open(file) };
	} catch (err) {
		const failure = new SpoolIntegrityError(`open failed (${describe(err)})`);
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// Best effort: never mask the classified failure.
		}
		throw failure;
	}
}

/** Closes (detached first) and always tries to remove the directory. */
export function closeAndRemove(
	h: FdHolder,
	dir: string,
	close: typeof closeSync = closeSync,
	remove: (dir: string) => void = (d) => rmSync(d, { recursive: true, force: true })
): void {
	try {
		detachAndClose(h, close);
	} finally {
		remove(dir);
	}
}

export { describe as ioErrorName };
