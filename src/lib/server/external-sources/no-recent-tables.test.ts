/**
 * td-bb214e: release 1 never names the 14-day latest-reports tables outside
 * migrations and tests, so release 2 can drop them while release 1 runs.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../../../..');
const NAMES = /external_recent_reports|external_stage_recent/;

function files(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const rel = relative(ROOT, p);
		if (name === 'node_modules' || rel.startsWith('backend/db/migrations')) continue;
		if (statSync(p).isDirectory()) out.push(...files(p));
		else if (/\.(ts|js|svelte|sql|sh)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(rel);
	}
	return out;
}

describe('no non-test code names the recent tables (td-bb214e)', () => {
	it('scans src/ and backend/ outside migrations and tests', () => {
		const hits = [...files(join(ROOT, 'src')), ...files(join(ROOT, 'backend'))].filter((f) => NAMES.test(readFileSync(join(ROOT, f), 'utf8')));
		expect(hits).toEqual([]);
	});
});
