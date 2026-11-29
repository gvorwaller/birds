/**
 * Norway connector (td-eec7db Phase 2 rev B): unit tests on recorded
 * Artskart records and a fake Artskart built from them. No network, no
 * database.
 */
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ContractError, rowsDigest as rowsDigestOf, validateChunkRows, type RecordRow } from '$server/external-sources/contract';
import { REGION_NAMES, REGION_TO_COUNTY, sightingUrl } from './config';
import { classifyName, compactRecord, decimal, isoDate, modifiedAt, noteParts, observerNames, recordId, type CompactRecord } from './records';
import { RecordSpool } from './spool';
import { ArtskartClient, ArtskartError, retryAfterMs } from './artskart';
import { CountyAggregate, partyText, placeLocality, type RegionPayload } from './aggregate';
import { monthRanges, readCounty, readSlice } from './fetch';
import { buildChunks, buildManifest, chunkRows } from './payload';
import { IngestCallError, IngestClient, ingestBase, type ClaimedLoad } from './ingest';
import { LoadError, chooseWindow, runLoad } from './run';
import { RECORDED, ddmmyyyy, fakeArtskart, makeRecord, type ArtskartRecord } from './fixtures/fake-artskart';
import { TODAY, WINDOW, nordlandRecords } from './fixtures/scenario';

const never = new AbortController().signal;
const noSleep = async () => {};

function client(records = nordlandRecords(), intercept?: Parameters<typeof fakeArtskart>[0]['intercept'], repeatRows?: (u: URL) => number) {
	const fake = fakeArtskart({ records, intercept, repeatRows });
	return { fake, artskart: new ArtskartClient({ fetch: fake.fetch, sleep: noSleep }) };
}

async function nordland(records = nordlandRecords(), opts = {}): Promise<RegionPayload> {
	const { artskart } = client(records);
	const agg = await readCounty(artskart, 'NO-18', 18, WINDOW, { pagesDone: 0, pagesTotal: 0 }, never, opts);
	return agg.payload();
}

const list = (records: Record<string, unknown>[], total = records.length, totalPages = 1) =>
	Response.json({ Observations: records, PageIndex: 0, PageSize: 5000, TotalCount: total, TotalPages: totalPages });

describe('config', () => {
	it('the county map matches the seed in migration 0096 exactly', () => {
		const sql = readFileSync(new URL('../../../backend/db/migrations/0096_artsobs_artskart_observers.sql', import.meta.url), 'utf8');
		const seeded = Object.fromEntries([...sql.matchAll(/\('artsobs', '(\d+)', '(NO-\d+)'\)/g)].map((m) => [m[2], Number(m[1])]));
		expect(seeded).toEqual(REGION_TO_COUNTY);
		expect(Object.keys(REGION_NAMES).sort()).toEqual(Object.keys(REGION_TO_COUNTY).sort());
	});

	it('links a report to Artsobservasjoner by its sighting number, else to Artskart, else nowhere', () => {
		expect(sightingUrl('36377855', null)).toBe('https://www.artsobservasjoner.no/Sighting/36377855');
		expect(sightingUrl(null, 'https://artskart.artsdatabanken.no/#featureInfo/x')).toBe('https://artskart.artsdatabanken.no/#featureInfo/x');
		expect(sightingUrl('abc', 'http://evil.example/')).toBeNull();
	});
});

describe('records (recorded Artskart records)', () => {
	it('reads every recorded record: date, decimal-comma coordinates, precision, count and party', () => {
		const party = compactRecord(RECORDED.party) as CompactRecord;
		expect(party).toMatchObject({ date: '2025-02-22', month: 2, municipality: 'Nesna', count: 1, observers: ['Observer B', 'Observer C'] });
		expect(party.lat).toBeCloseTo(Number(String(RECORDED.party.Latitude).replace(',', '.')), 5);
		expect(party.uncertainty).toBe(250);
		expect(party.url).toBe(`https://www.artsobservasjoner.no/Sighting/${RECORDED.party.CatalogNumber}`);
		expect((compactRecord(RECORDED.nullcount) as CompactRecord).count).toBeNull();
		expect((compactRecord(RECORDED.bigprec) as CompactRecord).uncertainty).toBe(10000);
		for (const raw of Object.values(RECORDED)) expect(compactRecord(raw)).not.toBe('undated');
	});

	it('names: species, subspecies (as eBird writes them) and everything else unkeyed; trailing spaces trimmed', () => {
		expect((compactRecord(RECORDED.trailing) as CompactRecord).taxon).toMatchObject({ canonical: 'Astur gentilis', rank: 'SPECIES' });
		expect((compactRecord(RECORDED.subsp) as CompactRecord).taxon).toEqual({
			id: String(RECORDED.subsp.TaxonId),
			canonical: 'Anas crecca carolinensis',
			raw: 'Anas crecca subsp. carolinensis',
			rank: 'SUBSPECIES',
			binomial: 'Anas crecca'
		});
		const genus = compactRecord(RECORDED.genus) as CompactRecord;
		expect(genus.taxon).toBeNull();
		expect(genus.otherName).toBe('Laridae');
		expect(classifyName('1', 'Cairina moschata var. domestica')).toMatchObject({ canonical: 'Cairina moschata domestica', rank: 'SUBSPECIES' });
		expect(classifyName('1', 'Phylloscopus collybita subsp. tristis/abietinus')).toMatchObject({ rank: 'SUBSPECIES' });
		expect(classifyName('1', 'Anas platyrhynchos x Anas acuta')).toBeNull();
		expect(classifyName(null, 'Anser anser')).toBeNull();
	});

	it('dates, numbers and observers are read strictly', () => {
		expect(isoDate('31.02.2025')).toBeNull();
		expect(isoDate('2025-02-01')).toBeNull();
		expect(decimal('15,4558')).toBe(15.4558);
		expect(decimal('')).toBeNull();
		expect(observerNames(' Ann  Lee |Bo|Ann Lee||')).toEqual(['Ann Lee', 'Bo']);
		expect(recordId({ Id: 'miljodir/rovbase/k1' })).toBeNull();
		expect(compactRecord({ ...RECORDED.species, CollectedDate: '1823' })).toBe('undated');
		const half = compactRecord({ ...RECORDED.species, Longitude: null }) as CompactRecord;
		expect([half.lat, half.lon]).toEqual([null, null]);
	});

	it('a party too long for one line names as many as fit, then "+N"', () => {
		const names = Array.from({ length: 13 }, (_, i) => `Observer Number ${i + 1} Longname`);
		const text = partyText(names)!;
		expect(text.length).toBeLessThanOrEqual(200);
		expect(text).toMatch(/^Observer Number 1 Longname, .* \+\d+$/);
		expect(partyText([])).toBeNull();
		expect(partyText(['A', 'B'])).toBe('A, B');
	});
});

describe('Artskart client', () => {
	it('asks for one county, birds, Artsobservasjoner, inclusive dates, one page', () => {
		const u = new URL(ArtskartClient.listUrl({ county: 18, from: '2025-05-01', to: '2025-05-31' }, 2, 5000));
		expect(u.origin + u.pathname).toBe('https://artskart.artsdatabanken.no/publicapi/api/observations/list');
		expect(Object.fromEntries(u.searchParams)).toEqual({
			'countys[]': '18',
			'taxongroups[]': '8',
			'collections[]': 'so2-birds',
			fromDate: '2025-05-01',
			toDate: '2025-05-31',
			pageSize: '5000',
			pageIndex: '2'
		});
	});

	it('retries 503, 429 (honouring Retry-After) and network errors; a 400 is final at once', async () => {
		const waits: number[] = [];
		let n = 0;
		const c = new ArtskartClient({
			sleep: async (ms) => void waits.push(ms),
			fetch: async () => {
				n++;
				if (n === 1) throw new TypeError('fetch failed');
				if (n === 2) return new Response('busy', { status: 503 });
				if (n === 3) return new Response('slow down', { status: 429, headers: { 'retry-after': '30' } });
				return list([]);
			}
		});
		expect((await c.page({ county: 18, from: '2025-01-01', to: '2025-01-31' }, 0, 10, never)).total).toBe(0);
		expect(n).toBe(4);
		expect(waits[2]).toBeGreaterThanOrEqual(30_000);
		const bad = new ArtskartClient({ sleep: noSleep, fetch: async () => new Response('no', { status: 400 }) });
		await expect(bad.page({ county: 18, from: '2025-01-01', to: '2025-01-31' }, 0, 10, never)).rejects.toMatchObject({ retryable: false });
	});

	it('gives up after five failures as retryable; an answer without counts is broken, never "no records"', async () => {
		let n = 0;
		const down = new ArtskartClient({ sleep: noSleep, fetch: async () => (n++, new Response('x', { status: 502 })) });
		await expect(down.page({ county: 18, from: '2025-01-01', to: '2025-01-31' }, 0, 10, never)).rejects.toMatchObject({ retryable: true });
		expect(n).toBe(5);
		for (const body of ['{"Message":"An error has occurred."}', 'null', '{"Observations":[],"TotalCount":"7","TotalPages":1}', 'not json']) {
			const c = new ArtskartClient({ sleep: noSleep, fetch: async () => new Response(body, { status: 200 }) });
			await expect(c.page({ county: 18, from: '2025-01-01', to: '2025-01-31' }, 0, 10, never)).rejects.toBeInstanceOf(ArtskartError);
		}
	});

	it('reads Retry-After as seconds or a date, capped at two minutes', () => {
		expect(retryAfterMs('5')).toBe(5000);
		expect(retryAfterMs('999')).toBe(120_000);
		expect(retryAfterMs(new Date(1_000_060_000).toUTCString(), 1_000_000_000)).toBe(60_000);
		expect(retryAfterMs('soon')).toBeNull();
	});
});

describe('paging', () => {
	it('slices are calendar months, clipped to the window and today', () => {
		const r = monthRanges('2024-10-01', '2026-10-23');
		expect(r).toHaveLength(25);
		expect(r[0]).toEqual(['2024-10-01', '2024-10-31']);
		expect(r[4]).toEqual(['2025-02-01', '2025-02-28']);
		expect(r[24]).toEqual(['2026-10-01', '2026-10-23']);
	});

	it('pages a slice whole and counts a row Artskart repeats only once', async () => {
		const { artskart } = client(nordlandRecords(), undefined, (u) => (u.searchParams.get('pageIndex') === '0' ? 2 : 0));
		const slice = await readSlice(artskart, { county: 18, from: '2025-04-01', to: '2025-04-30' }, { pagesDone: 0, pagesTotal: 0 }, never, { pageSize: 7 });
		// April 2025: 28 Goldcrests, the Narvik Fieldfares (3) and the teal.
		expect(slice.total).toBe(32);
		expect(new Set(slice.records.map((r) => r.id)).size).toBe(32);
		expect(slice.records).toHaveLength(32);
	});

	it('a slice whose count changes while read is read again from scratch', async () => {
		let added = false;
		const { artskart, fake } = client(nordlandRecords(), (url, records) => {
			if (!added && url.searchParams.get('pageIndex') === '1') {
				added = true;
				records.push(makeRecord(RECORDED.species3, { CollectedDate: '15.04.2025' }));
			}
		});
		const slice = await readSlice(artskart, { county: 18, from: '2025-04-01', to: '2025-04-30' }, { pagesDone: 0, pagesTotal: 0 }, never, { pageSize: 7 });
		expect(slice.total).toBe(33);
		expect(slice.records).toHaveLength(33);
		expect(fake.calls.filter((u) => u.searchParams.get('pageIndex') === '0')).toHaveLength(2);
	});

	it('a report deleted while its month is paged changes the count, so the month is read again', async () => {
		let deleted = false;
		const { artskart } = client(nordlandRecords(), (url, records) => {
			if (!deleted && url.searchParams.get('pageIndex') === '1') {
				deleted = true;
				records.splice(records.findIndex((r) => r.CollectedDate === '01.04.2025'), 1);
			}
		});
		const slice = await readSlice(artskart, { county: 18, from: '2025-04-01', to: '2025-04-30' }, { pagesDone: 0, pagesTotal: 0 }, never, { pageSize: 7 });
		expect(slice.total).toBe(31);
		expect(slice.records).toHaveLength(31);
		expect(slice.records.some((r) => r.date === '2025-04-01')).toBe(false);
	});

	it('a slice that never reads back whole fails as retryable; a record without an id is a broken answer', async () => {
		let n = 0;
		const { artskart } = client(nordlandRecords(), (url, records) => {
			if (url.searchParams.get('pageIndex') === '1') records.push(makeRecord(RECORDED.species3, { CollectedDate: `${String((n++ % 28) + 1).padStart(2, '0')}.04.2025` }));
		});
		await expect(
			readSlice(artskart, { county: 18, from: '2025-04-01', to: '2025-04-30' }, { pagesDone: 0, pagesTotal: 0 }, never, { pageSize: 7 })
		).rejects.toMatchObject({ retryable: true, message: expect.stringMatching(/never read back whole/) });
		const noId = new ArtskartClient({ sleep: noSleep, fetch: async () => list([{ ...RECORDED.species, Id: null }]) });
		await expect(readSlice(noId, { county: 18, from: '2025-03-01', to: '2025-03-31' }, { pagesDone: 0, pagesTotal: 0 }, never)).rejects.toMatchObject({
			retryable: true,
			message: expect.stringMatching(/no usable id/)
		});
	});

	it('a record whose date moves into a later month mid-read sends the county round again, counted once', async () => {
		let moved = false;
		const records = nordlandRecords();
		const { artskart, fake } = client(records, (url, rs) => {
			if (!moved && url.searchParams.get('fromDate') === '2025-05-01') {
				moved = true;
				// A Goldcrest already read in April is re-dated into May.
				rs.find((r) => r.CollectedDate === '01.04.2025')!.CollectedDate = '13.05.2025';
			}
		});
		const agg = await readCounty(artskart, 'NO-18', 18, WINDOW, { pagesDone: 0, pagesTotal: 0 }, never);
		expect(agg.payload().stats.records).toBe(54);
		expect(fake.calls.filter((u) => u.searchParams.get('fromDate') === '2024-10-01')).toHaveLength(2);
	});

	it('accepted limit: a report re-dated back into a month already read is missed by this load (CODEX1 rev B finding 4)', async () => {
		let moved = false;
		const { artskart, fake } = client(nordlandRecords(), (url, rs) => {
			if (!moved && url.searchParams.get('fromDate') === '2025-05-01') {
				moved = true;
				// A May Goldcrest (not yet read) is re-dated into April (already read).
				rs.find((r) => r.CollectedDate === '01.05.2025')!.CollectedDate = '15.04.2025';
			}
		});
		const agg = await readCounty(artskart, 'NO-18', 18, WINDOW, { pagesDone: 0, pagesTotal: 0 }, never);
		expect(agg.payload().stats.records).toBe(53);
		expect(fake.calls.filter((u) => u.searchParams.get('fromDate') === '2024-10-01')).toHaveLength(1);
	});

	it('a record with no readable date, or a date outside the month asked for, fails the load instead of shrinking the month (CODEX1 rev B finding 1)', async () => {
		const q = { county: 18, from: '2025-03-01', to: '2025-03-31' };
		for (const [bad, why] of [
			[{ ...RECORDED.species, Id: 'urn:uuid:bad-1', CollectedDate: '2025-03-05' }, /no readable date/],
			[{ ...RECORDED.species, Id: 'urn:uuid:bad-2', CollectedDate: '05.04.2025' }, /the date 2025-04-05/]
		] as const) {
			const c = new ArtskartClient({ sleep: noSleep, fetch: async () => list([RECORDED.species, bad]) });
			await expect(readSlice(c, q, { pagesDone: 0, pagesTotal: 0 }, never)).rejects.toMatchObject({ retryable: true, message: expect.stringMatching(why) });
		}
	});

	it('a county that keeps changing fails as retryable', async () => {
		const { artskart } = client(nordlandRecords(), (url, rs) => {
			// Every time May is read, another Goldcrest already read in April is re-dated into May.
			if (url.searchParams.get('fromDate') === '2025-05-01') rs.find((r) => r.Collector === 'Observer D' && r.CollectedDate.endsWith('.04.2025'))!.CollectedDate = '13.05.2025';
		});
		await expect(readCounty(artskart, 'NO-18', 18, WINDOW, { pagesDone: 0, pagesTotal: 0 }, never)).rejects.toMatchObject({
			retryable: true,
			message: expect.stringMatching(/kept changing/)
		});
	});
});

describe('counting (NO-18)', () => {
	it('counts the county and each municipality; another county is never read', async () => {
		const p = await nordland();
		expect(p.stats).toMatchObject({ records: 54, unkeyed: 1, noMunicipality: 1 });
		expect(p.places.map((x) => x.place_key)).toEqual(
			['NO-18', 'NO-18:Bodø', 'NO-18:Lurøy', 'NO-18:Narvik', 'NO-18:Nesna', 'NO-18:Rana', 'NO-18:Røst', 'NO-18:Saltdal'].sort((a, b) =>
				a === 'NO-18' ? -1 : b === 'NO-18' ? 1 : a.localeCompare(b)
			)
		);
		expect(p.places.some((x) => x.place_key.includes('Harstad'))).toBe(false);
	});

	it('species plus unkeyed equal every total exactly, and a total exists for every place × month', async () => {
		const p = await nordland();
		for (const place of p.places) {
			for (let m = 1; m <= 12; m++) {
				const t = p.totals.find((x) => x.place_key === place.place_key && x.month === m);
				expect(t, `${place.place_key} ${m}`).toBeDefined();
				const species = p.taxon_month.filter((x) => x.place_key === place.place_key && x.month === m).reduce((a, x) => a + x.reports, 0);
				expect(species + t!.unkeyed).toBe(t!.reports);
			}
		}
		expect(p.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'non_species_taxon', detail: 'Laridae', count: 1 })]));
	});

	it('a subspecies is sent under the name eBird uses, with its rank and raw name', async () => {
		const p = await nordland();
		expect(p.taxon_month.find((x) => x.place_key === 'NO-18:Røst')).toMatchObject({
			canonical_name: 'Anas crecca carolinensis',
			raw_name: 'Anas crecca subsp. carolinensis',
			rank: 'SUBSPECIES'
		});
		expect(p.taxon_month.find((x) => x.canonical_name === 'Astur gentilis')).toBeDefined();
	});

	it('observers rank by days out, then species; parties count for each person', async () => {
		const p = await nordland();
		const county = p.observers.filter((o) => o.place_key === 'NO-18');
		expect(county.map((o) => o.observer)).toEqual(['Observer D', 'Observer A', 'Observer B', 'Observer C']);
		expect(county[0]).toMatchObject({ rank: 1, days: 40, species: 1, reports: 40 });
		expect(county[1]).toMatchObject({ rank: 2, days: 8 });
		expect(p.observers.filter((o) => o.place_key === 'NO-18:Nesna').map((o) => o.observer)).toEqual(['Observer B', 'Observer C']);
		for (const o of p.observers) expect(o.days).toBeLessThanOrEqual(o.reports);
	});

	it('many reports on one big day rank below fewer reports on more days out', () => {
		const agg = new CountyAggregate('NO-18', WINDOW);
		const at = (who: string, day: string, n: number) => {
			for (let i = 0; i < n; i++) agg.add(compactRecord(makeRecord(RECORDED.species, { Collector: who, CollectedDate: ddmmyyyy(day) })) as CompactRecord);
		};
		at('Big Day', '2025-05-20', 30);
		for (const d of ['2025-05-01', '2025-05-02', '2025-05-03']) at('Patch Walker', d, 1);
		expect(agg.payload().observers.filter((o) => o.place_key === 'NO-18').map((o) => [o.observer, o.days, o.reports])).toEqual([
			['Patch Walker', 3, 3],
			['Big Day', 1, 30]
		]);
	});

	it('a taxon id that arrives under a second name keeps its first, with a note', () => {
		const agg = new CountyAggregate('NO-18', WINDOW);
		const a = compactRecord(RECORDED.species) as CompactRecord;
		const b = { ...(compactRecord(makeRecord(RECORDED.species)) as CompactRecord), taxon: { ...a.taxon!, canonical: 'Anser rubrirostris', raw: 'Anser rubrirostris' } };
		agg.add(a);
		agg.add(b);
		const p = agg.payload();
		expect(new Set(p.taxon_month.map((x) => x.canonical_name))).toEqual(new Set(['Anser anser']));
		expect(p.diagnostics.some((d) => d.code === 'taxon_renamed')).toBe(true);
	});

	it('sends the reports after the window as records only, with the party named (td-bb214e)', async () => {
		const p = await nordland();
		expect('recent' in p).toBe(false);
		const rows: RecordRow[] = [];
		const { artskart } = client(nordlandRecords());
		await readCounty(artskart, 'NO-18', 18, WINDOW, { pagesDone: 0, pagesTotal: 0 }, never, {}, { reset() {}, write: (r: RecordRow) => rows.push(r) } as unknown as RecordSpool);
		const after = rows.filter((r) => r.observed_on > WINDOW.end).map((r) => r.observed_on).sort().reverse();
		expect(after).toEqual(expect.arrayContaining(['2026-10-08', '2026-10-01']));
		expect(rows.filter((r) => r.observed_on > WINDOW.end).every((r) => r.observers.includes('Observer A'))).toBe(true);
		// The window total does not include the reports after it.
		expect(p.totals.find((t) => t.place_key === 'NO-18' && t.month === 10)!.reports).toBe(0);
	});

	it('localities: a pin only under the Phase 0 rule; imprecise ones are text', async () => {
		const p = await nordland();
		const bodo = p.localities.find((l) => l.place_key === 'NO-18:Bodø' && l.rank === 1)!;
		expect(bodo).toMatchObject({ placement: 'pin', uncertainty_m: 300 });
		expect(p.localities.find((l) => l.place_key === 'NO-18:Saltdal')).toMatchObject({ placement: 'text', lat: null, uncertainty_m: 10000 });
		expect(placeLocality({ n: 2, lat: [65], lon: [14], unc: [10] })).toMatchObject({ placement: 'text' });
		for (const l of p.localities) expect(l.placement === 'pin').toBe(l.lat !== null);
	});

	it('rows pass the app contract validator and chunk under the byte target', async () => {
		const p = await nordland();
		const chunks = buildChunks('NO-18', p);
		expect(chunks.map((c) => c.kind)).toEqual(expect.arrayContaining(['places', 'totals', 'taxon_month', 'localities', 'diagnostics', 'observers']));
		expect(chunks.map((c) => c.kind)).not.toContain('recent');
		for (const c of chunks) expect(Buffer.byteLength(JSON.stringify(c.rowData))).toBeLessThan(256 * 1024);
		const m = buildManifest(p, chunks, { window_start: WINDOW.start, window_end: WINDOW.end, retrieved_at: TODAY.toISOString(), source_snapshot: {}, filter_fingerprint: '0'.repeat(64) });
		expect(m.counts.observers).toBe(p.observers.length);
		// A source without store_observers refuses the observers chunk.
		const obs = chunks.find((c) => c.kind === 'observers')!;
		expect(() => validateChunkRows('observers', obs.rowData, obs.sha256, { region: 'NO-18', storeObservers: false })).toThrow(ContractError);
		expect(chunkRows('totals', Array.from({ length: 12_000 }, (_, i) => ({ place_key: 'NO-18', month: (i % 12) + 1, reports: i, unkeyed: 0 }))).every((c) => c.rows <= 5000)).toBe(true);
	});
});

describe('the window', () => {
	const load = { window_months: 24, window_ends: ['2026-09-30', '2026-08-31'] };
	it('ends with the latest end before today (Artskart is live) and starts 24 months earlier', () => {
		expect(chooseWindow(load, '2026-10-23')).toEqual(WINDOW);
	});
	it('a load whose ends are all today or later fails without a retry', () => {
		expect(() => chooseWindow({ window_months: 24, window_ends: ['2026-10-31'] }, '2026-10-23')).toThrow(LoadError);
	});
});

describe('ingest client', () => {
	const TOKEN = 'ext_' + 'A'.repeat(43);
	const base = ingestBase('http://127.0.0.1:3003/api/ingest/')!;

	it('accepts only an …/api/ingest/ base without credentials', () => {
		expect(ingestBase('http://127.0.0.1:3003/api/ingest/')).not.toBeNull();
		expect(ingestBase('http://127.0.0.1:3003/api/ingest')).toBeNull();
		expect(ingestBase('http://u:p@127.0.0.1/api/ingest/')).toBeNull();
		expect(ingestBase('ftp://127.0.0.1/api/ingest/')).toBeNull();
		expect(ingestBase(undefined)).toBeNull();
	});

	it('never sends the token outside the ingest path, and never follows a redirect', async () => {
		const seen: { url: string; redirect?: RequestRedirect }[] = [];
		const c = new IngestClient(base, TOKEN, {
			fetch: async (url, init) => {
				seen.push({ url, redirect: init?.redirect });
				return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } });
			},
			sleep: noSleep
		});
		await expect(c.post('../admin', {}, never)).rejects.toMatchObject({ code: 'origin' });
		await expect(c.post('https://evil.example/api/ingest/x', {}, never)).rejects.toMatchObject({ code: 'origin' });
		expect(seen).toEqual([]);
		const err = await c.post('loads/claim', {}, never).catch((e) => e);
		expect(err).toMatchObject({ code: 'redirect' });
		expect(seen).toEqual([{ url: 'http://127.0.0.1:3003/api/ingest/loads/claim', redirect: 'manual' }]);
		expect(String(err.message)).not.toContain(TOKEN);
	});

	it('sends its version and one stable start time on every call, retries included (td-afba28)', async () => {
		const seen: (Record<string, string> | undefined)[] = [];
		let n = 0;
		const c = new IngestClient(base, TOKEN, {
			fetch: async (_url, init) => {
				seen.push(init?.headers as Record<string, string>);
				return ++n === 1 ? new Response('{}', { status: 503 }) : new Response(null, { status: 204 });
			},
			sleep: noSleep,
			identity: { version: 'abc1234', startedAt: '2026-11-27T21:00:00.000Z' }
		});
		expect(await c.claim('claim-key-1', never)).toBeNull();
		expect(await c.claim('claim-key-2', never)).toBeNull();
		expect(seen).toHaveLength(3);
		for (const h of seen) {
			expect(h).toMatchObject({ 'x-connector-version': 'abc1234', 'x-connector-started': '2026-11-27T21:00:00.000Z' });
		}
		// Without an identity (an older build) nothing extra is sent.
		const plain: (Record<string, string> | undefined)[] = [];
		const old = new IngestClient(base, TOKEN, {
			fetch: async (_url, init) => (plain.push(init?.headers as Record<string, string>), new Response(null, { status: 204 })),
			sleep: noSleep
		});
		await old.claim('claim-key-3', never);
		expect(Object.keys(plain[0] ?? {})).not.toContain('x-connector-version');
	});

	it('retries 503 and network errors, returns null for 204, and classifies lease loss', async () => {
		let n = 0;
		const c = new IngestClient(base, TOKEN, {
			fetch: async () => {
				n++;
				if (n === 1) throw new TypeError('fetch failed');
				if (n === 2) return new Response('{}', { status: 503 });
				return new Response(null, { status: 204 });
			},
			sleep: noSleep
		});
		expect(await c.claim('claim-key-1', never)).toBeNull();
		expect(n).toBe(3);
		expect(new IngestCallError('x', 409, 'lease_expired').leaseLost).toBe(true);
		expect(new IngestCallError('x', 409, 'chunk_conflict').leaseLost).toBe(false);
		expect(new IngestCallError('x', 401, 'revoked').leaseLost).toBe(true);
		expect(new IngestCallError('x', 422, 'invalid').retryable).toBe(false);
	});

	it('a success answer without its body is retried, never read as done; 204 is a success only for a claim (CODEX1 rev B finding 3)', async () => {
		const LOAD = { id: '00000000-0000-4000-8000-000000000001', region_code: 'NO-18', attempt: 1, lease_token: '00000000-0000-4000-8000-000000000002', lease_expires_at: 'x', window_months: 24, window_ends: ['2026-09-30'] };
		const manifest = {} as never;
		let n = 0;
		const garbled = new IngestClient(base, TOKEN, { sleep: noSleep, fetch: async () => (n++, new Response('<html>proxy</html>', { status: 200 })) });
		await expect(garbled.finish(LOAD, manifest, never)).rejects.toMatchObject({ code: 'bad_answer', retryable: true });
		expect(n).toBe(5);
		const wrongShape = new IngestClient(base, TOKEN, { sleep: noSleep, fetch: async () => Response.json({ status: 'stored' }) });
		await expect(wrongShape.finish(LOAD, manifest, never)).rejects.toMatchObject({ code: 'bad_answer' });
		const noContent = new IngestClient(base, TOKEN, { sleep: noSleep, fetch: async () => new Response(null, { status: 204 }) });
		await expect(noContent.heartbeat(LOAD, { phase: 'x', done: 0, total: 0 }, never)).rejects.toMatchObject({ code: 'bad_answer' });
		await expect(noContent.chunk(LOAD, { chunk_id: 'c', kind: 'totals', sha256: 'x', rows: [] }, never)).rejects.toMatchObject({ code: 'bad_answer' });
		expect(await noContent.claim('claim-key-2', never)).toBeNull();
		let tries = 0;
		const recovers = new IngestClient(base, TOKEN, {
			sleep: noSleep,
			fetch: async () => (tries++ === 0 ? new Response('garbage', { status: 200 }) : Response.json({ status: 'done', result: { places: 1 } }))
		});
		expect(await recovers.finish(LOAD, manifest, never)).toEqual({ places: 1 });
	});

	it('a claim answer is checked whole and retried under the same key, never run half-formed (CODEX1 rev B re-review)', async () => {
		const good = { id: '00000000-0000-4000-8000-000000000001', region_code: 'NO-18', attempt: 1, lease_token: '00000000-0000-4000-8000-000000000002', lease_expires_at: '2026-10-27T17:00:00Z', window_months: 24, window_ends: ['2026-09-30', '2026-08-31'] };
		const { region_code: _r, ...noRegion } = good;
		const bad = [{}, noRegion, { ...good, lease_token: 'x' }, { ...good, attempt: 0 }, { ...good, window_ends: [] }, { ...good, window_ends: ['30.09.2026'] }, { ...good, window_ends: ['2026-09-15'] }, { ...good, window_ends: ['2026-02-31'] }, { ...good, window_months: 0 }, [good]];
		for (const load of bad) {
			let n = 0;
			const c = new IngestClient(base, TOKEN, { sleep: noSleep, fetch: async () => (n++, Response.json({ load })) });
			await expect(c.claim('claim-key-3', never), JSON.stringify(load)).rejects.toMatchObject({ code: 'bad_answer', retryable: true });
			expect(n).toBe(5);
		}
		const keys: string[] = [];
		let tries = 0;
		const recovers = new IngestClient(base, TOKEN, {
			sleep: noSleep,
			fetch: async (_url, init) => {
				keys.push(JSON.parse(String(init?.body)).idempotency_key);
				const t = tries++;
				return Response.json({ load: t === 0 ? noRegion : t === 1 ? { ...good, window_ends: ['2026-09-15'] } : good });
			}
		});
		expect(await recovers.claim('claim-key-4', never)).toEqual(good);
		expect(keys).toEqual(['claim-key-4', 'claim-key-4', 'claim-key-4']);
	});
});

describe('one load (fake app)', () => {
	const LOAD: ClaimedLoad = {
		id: '00000000-0000-4000-8000-000000000001',
		region_code: 'NO-18',
		attempt: 1,
		lease_token: '00000000-0000-4000-8000-000000000002',
		lease_expires_at: '2026-10-23T13:00:00Z',
		window_months: 24,
		window_ends: ['2026-09-30', '2026-08-31']
	};
	function fakeApp(answer: (path: string, body: Record<string, unknown>) => Response | null = () => null) {
		const calls: { path: string; body: Record<string, unknown> }[] = [];
		const ingest = new IngestClient(ingestBase('http://app.test/api/ingest/')!, 'ext_' + 'B'.repeat(43), {
			sleep: noSleep,
			fetch: async (url, init) => {
				const path = new URL(url).pathname.replace('/api/ingest/', '');
				const body = JSON.parse(String(init?.body));
				calls.push({ path, body });
				const forced = answer(path, body);
				if (forced) return forced;
				if (path.endsWith('/finish')) return Response.json({ status: 'done', result: { ok: true } });
				if (path.endsWith('/fail')) return Response.json({ status: 'queued' });
				return Response.json({ status: 'stored', lease_expires_at: 'x' });
			}
		});
		return { ingest, calls };
	}
	const run = (artskart: ArtskartClient, ingest: IngestClient, stop = never, logs: string[] = [], spoolDir?: string) =>
		runLoad({ artskart, ingest, log: (e) => void logs.push(e), now: () => TODAY, spoolDir }, LOAD, stop);

	it('sends every chunk and a manifest that adds up, then finishes', async () => {
		const { artskart } = client();
		const { ingest, calls } = fakeApp();
		const logs: string[] = [];
		expect(await run(artskart, ingest, never, logs)).toBe('done');
		const chunks = calls.filter((c) => c.path.endsWith('/chunks'));
		const manifest = calls.find((c) => c.path.endsWith('/finish'))!.body.manifest as {
			chunks: { chunk_id: string }[];
			window_end: string;
			source_snapshot: Record<string, unknown>;
			counts: Record<string, number>;
		};
		expect(manifest.chunks.map((c) => c.chunk_id)).toEqual(chunks.map((c) => c.body.chunk_id));
		expect(manifest.window_end).toBe('2026-09-30');
		expect(manifest.source_snapshot).toEqual({ api: 'artskart-publicapi-v1', collection: 'so2-birds', taxon_group: 8, county: 18, through: '2026-10-23' });
		expect(manifest.counts.observers).toBeGreaterThan(0);
		expect(calls.every((c) => c.body.lease_token === LOAD.lease_token && c.body.attempt === 1)).toBe(true);
		expect(calls.some((c) => c.path.endsWith('/heartbeat'))).toBe(true);
		expect(logs).toContain('load_done');
	});

	// td-bb214e: a spool failure before /finish is retryable; a cleanup failure after it is not a failure.
	describe('record spool failures', () => {
		const real = { open: (p: string) => openSync(p, 'w', 0o600), write: writeSync, close: closeSync };
		const runWith = (spoolIo: Record<string, unknown>, ingest: IngestClient, heartbeatMs?: number) =>
			runLoad({ artskart: client().artskart, ingest, log: () => {}, now: () => TODAY, spoolIo: { ...real, ...spoolIo } as never, heartbeatMs }, LOAD, never);

		it('a cut-off last line fails the load as retryable and never finishes', async () => {
			const { ingest, calls } = fakeApp();
			const cut = ((fd: number, buf: Buffer, off = 0, len = buf.length - off) => {
				writeSync(fd, buf, off, len - 7);
				return len;
			}) as unknown as typeof writeSync;
			expect(await runWith({ write: cut }, ingest)).toBe('failed');
			expect(calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: true, reason: expect.stringMatching(/record spool/) });
			expect(calls.some((c) => c.path.endsWith('/finish'))).toBe(false);
		});

		it('a missing temp folder fails the load as retryable (CODEX1 code review F2)', async () => {
			const { ingest, calls } = fakeApp();
			const outcome = await runLoad(
				{ artskart: client().artskart, ingest, log: () => {}, now: () => TODAY, spoolDir: '/nonexistent/birds-spool-parent' },
				LOAD,
				never
			);
			expect(outcome).toBe('failed');
			expect(calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: true });
			expect(String(calls.find((c) => c.path.endsWith('/fail'))!.body.reason)).not.toContain('/nonexistent');
		});

		it('a write that cannot complete fails the load as retryable and never finishes', async () => {
			const { ingest, calls } = fakeApp();
			expect(await runWith({ write: (() => 0) as unknown as typeof writeSync }, ingest)).toBe('failed');
			expect(calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: true });
			expect(calls.some((c) => c.path.endsWith('/finish'))).toBe(false);
		});

		it('a cleanup failure after a successful finish keeps "done" and releases the timers', async () => {
			const { ingest, calls } = fakeApp();
			let removed = '';
			const failRemove = (dir: string) => {
				rmSync(dir, { recursive: true, force: true });
				removed = dir;
				throw new Error('EBUSY');
			};
			const outcome = await runWith({ remove: failRemove }, ingest, 5);
			expect(removed).not.toBe('');
			expect(outcome).toBe('done');
			expect(calls.filter((c) => c.path.endsWith('/finish'))).toHaveLength(1);
			expect(calls.some((c) => c.path.endsWith('/fail'))).toBe(false);
			const beats = calls.filter((c) => c.path.endsWith('/heartbeat')).length;
			await new Promise((r) => setTimeout(r, 40));
			expect(calls.filter((c) => c.path.endsWith('/heartbeat')).length).toBe(beats);
		});
	});

	it('a lost lease stops the load without calling fail', async () => {
		const { artskart } = client();
		const { ingest, calls } = fakeApp((path) => (path.endsWith('/heartbeat') ? Response.json({ error: 'lease_expired', message: 'x' }, { status: 409 }) : null));
		expect(await run(artskart, ingest)).toBe('lease_lost');
		expect(calls.some((c) => c.path.endsWith('/fail') || c.path.endsWith('/chunks'))).toBe(false);
	});

	it('Artskart down: the load fails as retryable; stopped: it goes back to the queue', async () => {
		const down = new ArtskartClient({ sleep: noSleep, fetch: async () => new Response('x', { status: 503 }) });
		const a = fakeApp();
		expect(await run(down, a.ingest)).toBe('failed');
		expect(a.calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: true });

		const stop = new AbortController();
		const { artskart } = client(nordlandRecords(), () => void stop.abort(new Error('shutdown')));
		const b = fakeApp();
		expect(await run(artskart, b.ingest, stop.signal)).toBe('stopped');
		expect(b.calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: true, reason: expect.stringMatching(/back to the queue/) });
	});

	it('a county Artskart has nothing for never publishes zeros', async () => {
		const { artskart } = client(nordlandRecords().map((r) => ({ ...r, __county: 19 })) as ArtskartRecord[]);
		const { ingest, calls } = fakeApp();
		expect(await run(artskart, ingest)).toBe('failed');
		expect(calls.some((c) => c.path.endsWith('/chunks') || c.path.endsWith('/finish'))).toBe(false);
		expect(calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: true, reason: expect.stringMatching(/no bird reports/) });
	});

	it('a garbled answer to finish fails the load as retryable, never reports done (CODEX1 rev B finding 3)', async () => {
		const { artskart } = client();
		const logs: string[] = [];
		const { ingest, calls } = fakeApp((path) => (path.endsWith('/finish') ? new Response('<html>502 from a proxy</html>', { status: 200 }) : null));
		expect(await run(artskart, ingest, never, logs)).toBe('failed');
		expect(logs).not.toContain('load_done');
		expect(calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: true });
	});

	it('a chunk the app rejects as invalid fails the load without a retry', async () => {
		const { artskart } = client();
		const { ingest, calls } = fakeApp((path) => (path.endsWith('/chunks') ? Response.json({ error: 'observer', message: 'no observers here' }, { status: 422 }) : null));
		expect(await run(artskart, ingest)).toBe('failed');
		expect(calls.find((c) => c.path.endsWith('/fail'))!.body).toMatchObject({ retryable: false });
	});

	it('the dates in a recorded record are what the fake serves', () => {
		expect(ddmmyyyy('2025-04-01')).toBe('01.04.2025');
	});

	it('sends every record and its taxa, counted in the manifest, and removes the spool after (td-769300)', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'birds-spool-test-'));
		try {
			const { artskart } = client();
			const { ingest, calls } = fakeApp();
			expect(await run(artskart, ingest, never, [], dir)).toBe('done');
			const recordChunks = calls.filter((c) => c.path.endsWith('/chunks') && c.body.kind === 'records');
			const sentRecords = recordChunks.flatMap((c) => c.body.rows as { upstream_record_id: string }[]);
			const manifest = calls.find((c) => c.path.endsWith('/finish'))!.body.manifest as { counts: Record<string, number> };
			expect(sentRecords.length).toBe(inCountyThrough().length);
			expect(new Set(sentRecords.map((r) => r.upstream_record_id)).size).toBe(sentRecords.length);
			expect(manifest.counts.records).toBe(sentRecords.length);
			expect(manifest.counts.taxa).toBeGreaterThan(0);
			expect(readdirSync(dir)).toEqual([]);

			// A failed load removes it too.
			const down = new ArtskartClient({ sleep: noSleep, fetch: async () => new Response('x', { status: 503 }) });
			expect(await run(down, fakeApp().ingest, never, [], dir)).toBe('failed');
			expect(readdirSync(dir)).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

/** The scenario's NO-18 records from the window start through today, as the connector reads them. */
function inCountyThrough(records = nordlandRecords()): CompactRecord[] {
	return records
		.filter((r) => r.__county === 18)
		.map((r) => compactRecord(r) as CompactRecord)
		.filter((r) => r.date >= WINDOW.start && r.date <= WINDOW.through);
}

describe('every detail of a record (td-769300)', () => {
	it('reads the Norwegian name, the mainland Red List entry, behaviour, sex, municipality number and modified time', () => {
		// The recorded subspecies lists the Svalbard Red List (NA) before the mainland one (LC).
		const teal = compactRecord(RECORDED.subsp) as CompactRecord;
		expect(teal).toMatchObject({
			localName: 'amerikakrikkand',
			redList: 'LC',
			behaviour: ['stationary'],
			sex: 'male',
			municipalityId: String(RECORDED.subsp.MunicipalityId),
			modifiedAt: '2025-10-07T19:22:18.860437',
			photos: null,
			dataset: null,
			notes: null,
			activity: null,
			validation: null
		});
		expect(teal.redListUrl).toMatch(/^https:\/\/artsdatabanken\.no\/lister\/rodlisteforarter\/2021\/\d+$/);
		const gulls = compactRecord(RECORDED.genus) as CompactRecord;
		expect(gulls).toMatchObject({ taxon: null, taxonId: String(RECORDED.genus.TaxonId), localName: 'måkefamilien', redList: null });
	});

	it('reads notes, photos and a survey project in the shapes Artskart sends them (sample of 2026-10-28)', () => {
		const r = compactRecord(
			makeRecord(RECORDED.species, {
				Notes: 'Activity: Forage. Validationstatus: Approved Documented',
				ThumbImgUrls: [
					{ ThumbId: '13747732', ImageUrl: 'https://www.artsobservasjoner.no/MediaLibrary/2025/3/a_image.jpg', Collector: 'Observer A' },
					{ ThumbId: '13747733', ImageUrl: 'http://insecure.example/b.jpg', Collector: 'Observer A' }
				],
				DatasetName: 'Seapop Saltenfjorden',
				Behavior: ['Feeding', 'feeding', '!!']
			})
		) as CompactRecord;
		expect(r).toMatchObject({
			activity: 'Forage',
			validation: 'Approved Documented',
			notes: 'Activity: Forage. Validationstatus: Approved Documented',
			photos: [{ url: 'https://www.artsobservasjoner.no/MediaLibrary/2025/3/a_image.jpg', by: 'Observer A' }],
			dataset: 'Seapop Saltenfjorden',
			behaviour: ['feeding']
		});
	});

	it('splits the structured notes and keeps unknown text only as notes', () => {
		expect(noteParts('Validationstatus: Approved Documented')).toEqual({ activity: null, validation: 'Approved Documented' });
		expect(noteParts('Activity: Display/Song.')).toEqual({ activity: 'Display/Song', validation: null });
		expect(noteParts('Seen from the ferry')).toEqual({ activity: null, validation: null });
		expect(noteParts(null)).toEqual({ activity: null, validation: null });
	});

	it('keeps the modified time as given, cut to microseconds, and drops an unreadable one', () => {
		expect(modifiedAt('2026-01-26T13:08:14.6031146')).toBe('2026-01-26T13:08:14.603114');
		expect(modifiedAt('2026-01-26T13:08:14')).toBe('2026-01-26T13:08:14');
		expect(modifiedAt('2026-02-30T13:08:14.1')).toBeNull();
		expect(modifiedAt('yesterday')).toBeNull();
	});

	it('every in-county record from the window start through today goes to the spool, each taxon once', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'birds-spool-test-'));
		const spool = new RecordSpool(dir);
		try {
			const records = nordlandRecords();
			const { artskart } = client(records);
			const agg = await readCounty(artskart, 'NO-18', 18, WINDOW, { pagesDone: 0, pagesTotal: 0 }, never, {}, spool);
			const p = agg.payload();
			const rows: { upstream_record_id: string; place_key: string; upstream_taxon_id: string; canonical_name: string }[] = [];
			for await (const c of spool.chunks(200 * 1024)) {
				validateChunkRows('records', c.rowData, c.sha256, { region: 'NO-18', storeObservers: true });
				rows.push(...(c.rowData as typeof rows));
			}
			const expected = inCountyThrough(records);
			expect(rows.map((r) => r.upstream_record_id).sort()).toEqual(expected.map((r) => r.id).sort());
			expect(p.stats.recordRows).toBe(expected.length);
			// Records after the window end are kept too (the counts stop at the window end).
			expect(expected.some((r) => r.date > WINDOW.end)).toBe(true);
			validateChunkRows('taxa', p.taxa, rowsDigestOf(p.taxa), { region: 'NO-18', storeObservers: true });
			const keys = p.taxa.map((t) => `${t.upstream_taxon_id}|${t.canonical_name}`);
			expect(new Set(keys).size).toBe(keys.length);
			for (const r of rows) expect(keys).toContain(`${r.upstream_taxon_id}|${r.canonical_name}`);
			expect(p.taxa.find((t) => t.canonical_name === 'Laridae')).toMatchObject({ rank: 'OTHER', local_name: 'måkefamilien' });
			expect(p.taxa.find((t) => t.canonical_name === 'Anas crecca carolinensis')).toMatchObject({ rank: 'SUBSPECIES', red_list: 'LC' });
		} finally {
			spool.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("places a municipality at the median of its window records and keeps Artskart's number for it", async () => {
		const records = nordlandRecords();
		const p = await nordland(records);
		const region = p.places.find((x) => x.place_key === 'NO-18')!;
		expect(region).toMatchObject({ lat: null, lon: null, upstream_place_id: null });
		const bodo = p.places.find((x) => x.place_key === 'NO-18:Bodø')!;
		expect(bodo.upstream_place_id).toBe(String(RECORDED.species.MunicipalityId));
		const lats = records
			.filter((r) => r.__county === 18 && r.Municipality === 'Bodø')
			.map((r) => compactRecord(r) as CompactRecord)
			.filter((r) => r.date >= WINDOW.start && r.date <= WINDOW.end && r.lat !== null)
			.map((r) => r.lat!)
			.sort((a, b) => a - b);
		const mid = lats.length >> 1;
		const median = lats.length % 2 ? lats[mid] : (lats[mid - 1] + lats[mid]) / 2;
		expect(bodo.lat).toBe(Math.round(median * 1e3) / 1e3);
	});

	// Guards the behaviour, not the explicit close: Node 22 and 24 release the
	// file on an early exit even without it (probe 2026-10-28).
	it('a send that stops after the first chunk releases the file it was reading (CODEX1 td-769300 F1)', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'birds-spool-test-'));
		const spool = new RecordSpool(dir);
		try {
			const row = (i: number) => ({ upstream_record_id: `r${i}`, place_key: 'NO-18', upstream_taxon_id: '1', canonical_name: 'Anser anser', observed_on: '2025-01-01', count: 1, locality: 'x'.repeat(200), lat: null, lon: null, uncertainty_m: null, observers: [], behaviour: [], activity: null, validation: null, notes: null, sex: null, photos: null, dataset: null, record_url: null, upstream_modified_at: null });
			for (let i = 0; i < 6000; i++) spool.write(row(i));
			const before = readdirSync('/dev/fd').length;
			const chunks = spool.chunks(2000);
			const first = await chunks.next();
			expect(first.done).toBe(false);
			expect(readdirSync('/dev/fd').length).toBeGreaterThan(before - 1);
			await chunks.return(undefined);
			// The writer's descriptor closed when reading began; the reader's closes asynchronously.
			for (let i = 0; i < 50 && readdirSync('/dev/fd').length > before - 1; i++) await new Promise((r) => setTimeout(r, 10));
			expect(readdirSync('/dev/fd').length).toBeLessThanOrEqual(before - 1);
		} finally {
			spool.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('the spool starts empty on every county read, splits under the byte target and leaves nothing behind', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'birds-spool-test-'));
		const spool = new RecordSpool(dir);
		try {
			const row = (i: number) => ({ upstream_record_id: `r${i}`, place_key: 'NO-18', upstream_taxon_id: '1', canonical_name: 'Anser anser', observed_on: '2025-01-01', count: 1, locality: 'x'.repeat(200), lat: null, lon: null, uncertainty_m: null, observers: [], behaviour: [], activity: null, validation: null, notes: null, sex: null, photos: null, dataset: null, record_url: null, upstream_modified_at: null });
			for (let i = 0; i < 5; i++) spool.write(row(i));
			spool.reset();
			for (let i = 10; i < 30; i++) spool.write(row(i));
			const chunks = [];
			for await (const c of spool.chunks(2000)) chunks.push(c);
			expect(chunks.flatMap((c) => (c.rowData as { upstream_record_id: string }[]).map((r) => r.upstream_record_id))).toEqual(Array.from({ length: 20 }, (_, i) => `r${i + 10}`));
			expect(chunks.length).toBeGreaterThan(1);
			expect(chunks.map((c) => c.chunk_id)).toEqual(chunks.map((_, i) => `records-${i + 1}`));
			for (const c of chunks.slice(0, -1)) expect(Buffer.byteLength(JSON.stringify(c.rowData))).toBeLessThanOrEqual(2000 + c.rows);
		} finally {
			spool.close();
			spool.close();
			expect(readdirSync(dir)).toEqual([]);
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
