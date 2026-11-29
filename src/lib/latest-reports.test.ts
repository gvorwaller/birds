import { describe, expect, it } from 'vitest';
import { coverageFromSnapshot, coverageOf } from './external-coverage';
import { restoreDecision } from './forecast-restore';
import { speciesPageHref } from './forecast-species-links';
import { latestOptionLabel, latestParam, normalizeLatestParam, parseLatestChoice } from './time-windows';
import { partyLabel } from './server/external-sources/reports';
import { partyText } from '../connectors/shared/aggregate';

describe('the Latest reports choice (td-bb214e)', () => {
	it('parses the four windows; anything else is the default', () => {
		expect(parseLatestChoice('14')).toBe(14);
		expect(parseLatestChoice('90')).toBe(90);
		for (const v of [null, undefined, '', 'newest', 'bogus', '7', '1', '365', '0x3c', '6e1', '60.0', ' 60', '060']) expect(parseLatestChoice(v)).toBe('newest');
		expect(parseLatestChoice(60)).toBe(60);
		expect(parseLatestChoice(61)).toBe('newest');
	});

	it('writes the parsed choice into a URL, never the default', () => {
		expect(latestParam('newest')).toBeNull();
		expect(latestParam(60)).toBe('60');
		const norm = (q: string) => normalizeLatestParam(new URLSearchParams(q)).toString();
		expect(norm('species=eurbla&latest=newest&month=11')).toBe('species=eurbla&month=11');
		expect(norm('species=eurbla&latest=bogus')).toBe('species=eurbla');
		expect(norm('species=eurbla&latest=60')).toBe('species=eurbla&latest=60');
		expect(norm('species=eurbla&latest=0x3c')).toBe('species=eurbla');
	});

	it('labels the options like the home page Window', () => {
		expect(latestOptionLabel('newest')).toBe('10 newest');
		expect(latestOptionLabel(14)).toBe('Last 14 days');
		expect(latestOptionLabel(90)).toBe('Last 90 days');
	});

	it('carries the parsed choice through the change-species and search-result links', () => {
		const st = { country: 'SE', region: 'SE-AB', county: null, month: 11 };
		expect(speciesPageHref({ ...st, latest: '60' }, 'eurbla')).toBe('?species=eurbla&country=SE&region=SE-AB&month=11&latest=60');
		expect(speciesPageHref({ ...st, latest: null }, 'eurbla')).toBe('?species=eurbla&country=SE&region=SE-AB&month=11');
	});
});

describe('restoring a remembered search keeps latest to Species (td-bb214e)', () => {
	const saved = 'species=eurbla&region=SE-AB&latest=60&month=11';
	const target = (cur: string, sv: string, mode: 'area' | 'species') => {
		const d = restoreDecision(cur, sv, mode);
		if (!d.restore) throw new Error('expected a restore');
		return new URLSearchParams(d.target).get('latest');
	};
	it('Species: a live number wins, an explicit default or bad value deletes, absent keeps', () => {
		expect(target('latest=14', saved, 'species')).toBe('14');
		expect(target('latest=newest', saved, 'species')).toBeNull();
		expect(target('latest=bogus', saved, 'species')).toBeNull();
		expect(target('latest=6e1', saved, 'species')).toBeNull();
		expect(target('', saved, 'species')).toBe('60');
	});
	it('Species: a saved non-canonical value is normalized out of the target', () => {
		expect(target('month=12', 'species=eurbla&latest=bogus&month=11', 'species')).toBeNull();
		expect(target('month=12', 'species=eurbla&latest=newest&month=11', 'species')).toBeNull();
	});
	it('Area never gains or keeps latest', () => {
		expect(target('latest=60', 'place=Oslo&month=11', 'area')).toBeNull();
		expect(target('', 'place=Oslo&latest=60', 'area')).toBeNull();
	});
});

describe('one coverage end for every load (td-bb214e)', () => {
	const at = (iso: string) => new Date(iso);
	it('an explicit through must lie after the window and no later than both UTC days', () => {
		const base = { windowEnd: '2026-10-31', hasThrough: true, retrievedAt: at('2026-11-28T08:00:00Z'), finishedAt: at('2026-11-28T08:10:00Z') };
		expect(coverageOf({ ...base, through: '2026-11-28' })).toEqual({ kind: 'through', end: '2026-11-28' });
		expect(coverageOf({ ...base, through: '2026-10-31' }).kind).toBe('invalid');
		expect(coverageOf({ ...base, through: '2026-11-29' }).kind).toBe('invalid');
		expect(coverageOf({ ...base, through: '2026-02-31' }).kind).toBe('invalid');
		// through equal to the retrieval day but past the finish day (23:59 finish, 00:01 retrieval).
		expect(
			coverageOf({ ...base, through: '2026-11-29', retrievedAt: at('2026-11-29T00:01:00Z'), finishedAt: at('2026-11-28T23:59:00Z') }).kind
		).toBe('invalid');
	});
	it('an omitted through ends on the earlier UTC day, with its basis; a tie is the retrieval day', () => {
		const om = (r: string, f: string) => coverageOf({ windowEnd: '2026-10-31', hasThrough: false, through: undefined, retrievedAt: at(r), finishedAt: at(f) });
		expect(om('2026-11-25T00:30:00Z', '2026-11-28T10:00:00Z')).toEqual({ kind: 'omitted', end: '2026-11-25', basis: 'retrieved' });
		expect(om('2026-11-26T00:01:00Z', '2026-11-25T23:59:00Z')).toEqual({ kind: 'omitted', end: '2026-11-25', basis: 'loaded' });
		expect(om('2026-11-25T01:00:00Z', '2026-11-25T02:00:00Z')).toEqual({ kind: 'omitted', end: '2026-11-25', basis: 'retrieved' });
		expect(om('2026-10-30T00:00:00Z', '2026-11-28T00:00:00Z').kind).toBe('invalid');
	});
	it('a JSON null through counts as omitted; a missing retrieved_at or an unparseable through is invalid', () => {
		expect(coverageFromSnapshot('2026-10-31', { through: null }, '2026-11-25T00:00:00Z', '2026-11-25T00:10:00Z').kind).toBe('omitted');
		expect(coverageFromSnapshot('2026-10-31', { through: 'Nov 25' }, '2026-11-25T00:00:00Z', '2026-11-25T00:10:00Z').kind).toBe('invalid');
		expect(coverageFromSnapshot('2026-10-31', {}, null, '2026-11-25T00:10:00Z').kind).toBe('invalid');
		expect(coverageFromSnapshot('2026-10-31', null, '2026-11-25T00:00:00Z', null).kind).toBe('invalid');
	});
});

describe("the observer line from a record's stored names (td-bb214e)", () => {
	const names = (n: number, f = (i: number) => `Observer ${String(i + 1).padStart(2, '0')}`) => Array.from({ length: n }, (_, i) => f(i));
	it("matches the connector's partyText for parties under 50 whose first name fits", () => {
		for (const party of [[], ['Kari Nordmann'], names(3), names(16), names(30), names(49)]) {
			expect(partyLabel(party)).toBe(partyText(party));
		}
	});
	it('50 stored names with some left out: "+N or more", chosen against that suffix', () => {
		const t = partyLabel(names(50))!;
		expect(t.endsWith(' +36 or more')).toBe(true);
		expect(t.length).toBeLessThanOrEqual(200);
		expect(partyText(names(50))!.endsWith(' +35')).toBe(true);
	});
	it('50 short names that all fit are shown as they are', () => {
		const t = partyLabel(names(50, (i) => String.fromCharCode(65 + (i % 26))))!;
		expect(t).not.toMatch(/\+/);
		expect(t.split(', ')).toHaveLength(50);
	});
	it('never splits a character made of a surrogate pair when cutting (CODEX1 code review round 14 F1)', () => {
		const t = partyLabel(['A'.repeat(196) + '𠮷田', 'B'])!;
		expect(t.endsWith(' +1')).toBe(true);
		expect(t.length).toBeLessThanOrEqual(200);
		expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t)).toBe(false);
		expect(Buffer.from(t, 'utf8').toString('utf8')).toBe(t);
	});

	it('a first name that fills the budget is cut to keep its suffix', () => {
		const long = 'x'.repeat(200);
		expect(partyLabel([long])).toBe(long);
		const t = partyLabel([long, ...names(49)])!;
		expect(t.endsWith(' +49 or more')).toBe(true);
		expect(t.length).toBeLessThanOrEqual(200);
	});
});

describe('stored failure reasons as viewers see them (td-bb214e, CODEX1 code review round 5 F1)', async () => {
	const { viewerError } = await import('./server/external-sources/reports');
	const { sanitizeReason } = await import('./server/external-sources/contract');
	it('replaces sighting and record ids from older reasons, and leaves counts alone', () => {
		expect(viewerError('Artportalen county 6 2026-05-01–2026-05-31: sighting 123456789 has the date 2026-06-01; not publishing a month that would lose it')).toBe(
			'Artportalen county 6 2026-05-01–2026-05-31: a sighting has the date 2026-06-01; not publishing a month that would lose it'
		);
		expect(viewerError('Artportalen county 6 kept changing while read (sighting 98765 turned up in two months); try again later')).toBe(
			'Artportalen county 6 kept changing while read (a sighting turned up in two months); try again later'
		);
		expect(viewerError('Record urn:uuid:b4d7ce83-7654-42c9-bdf7-4e7ab3b371b8 names a taxon that was never sent.')).toBe('a record names a taxon that was never sent.');
		expect(viewerError('Artskart county 18 2026-05-01–2026-05-31: record 4011 has no readable date')).toBe('Artskart county 18 2026-05-01–2026-05-31: a record has no readable date');
		for (const keep of ['3 records are dated outside the load\'s coverage.', 'The manifest counts 3 records rows; 2 were received.', 'a record names a taxon that was never sent.'])
			expect(viewerError(keep)).toBe(keep);
		expect(viewerError(null)).toBeNull();
		// A record id with no digit (the id grammar allows it).
		expect(viewerError('Record abc names a taxon that was never sent.')).toBe('a record names a taxon that was never sent.');
		expect(viewerError('Artskart county 18 2026-05-01–2026-05-31: record urn:abc-def has the date 2026-06-02')).toBe(
			'Artskart county 18 2026-05-01–2026-05-31: a record has the date 2026-06-02'
		);
		expect(viewerError('Artskart county 18 kept changing while read (record x.y turned up in two months)')).toBe(
			'Artskart county 18 kept changing while read (a record turned up in two months)'
		);
		// Through the stored path: failLoad's sanitizeReason may insert "[redacted]" inside the id.
		const stored = sanitizeReason('Record urn:ext_source:12345 names a taxon that was never sent.');
		expect(viewerError(stored)).toBe('a record names a taxon that was never sent.');
		expect(viewerError(stored)).not.toContain('12345');
		// The messages the connectors write now pass through unchanged.
		for (const now of [
			'Artportalen county 6 2026-05-01–2026-05-31: a sighting has the date 2026-06-01; not publishing a month that would lose it',
			'Artportalen county 6 2026-05-01–2026-05-31 never read back whole (a sighting came back changed within one read); try again later',
			'Artportalen county 6 kept changing while read (a sighting turned up in two months); try again later',
			'Artskart county 18 2026-05-01–2026-05-31: a record has no readable date; not publishing a month that would lose it',
			'Artskart county 18 kept changing while read (a record turned up in two months); try again later'
		])
			expect(viewerError(now)).toBe(now);
	});
});
