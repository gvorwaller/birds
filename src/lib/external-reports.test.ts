import { describe, expect, it } from 'vitest';
import {
	busiestMonths,
	externalRegionHref,
	latestCaption,
	loadReportCountText,
	pickedRegion,
	monthCaption,
	restrictedLabel,
	rankPlaces,
	reportDate,
	reportsText,
	shareText,
	speciesInMonth,
	speciesShown,
	tripPlanHref,
	whereWhenHref,
	windowLabel
} from './external-reports';

describe('external report wording (td-eec7db Phase 3)', () => {
	it('labels an inclusive window by its months', () => {
		expect(windowLabel('2024-10-01', '2026-09-30')).toBe('Oct 2024 – Sep 2026');
	});

	it('counts reports in words', () => {
		expect(reportsText(1)).toBe('1 report');
		expect(reportsText(0)).toBe('0 reports');
		expect(reportsText(1204)).toBe('1,204 reports');
	});

	it('gives a share only with a denominator, and never rounds a real share to 0%', () => {
		expect(shareText(142, 7890)).toBe('1.8%');
		expect(shareText(1, 32195)).toBe('under 0.1%');
		expect(shareText(0, 100)).toBe('0.0%');
		expect(shareText(5, 0)).toBeNull();
	});

	it('puts the share in full prose beside its denominator, as what the monthly counts identify (td-bb214e)', () => {
		expect(monthCaption(142, 7890, 6, 'Nordland', 'Eurasian Blackbird')).toBe(
			'The monthly counts identify 142 of the 7,890 bird reports in Nordland in June as Eurasian Blackbird (1.8%).'
		);
		expect(monthCaption(1, 1, 6, 'Nordland', 'Eurasian Blackbird')).toBe(
			'The monthly counts identify the 1 bird report in Nordland in June as Eurasian Blackbird (100.0%).'
		);
		expect(monthCaption(1, 2, 10, 'Stockholm', 'Eurasian Blackbird')).toBe(
			'The monthly counts identify 1 of the 2 bird reports in Stockholm in October as Eurasian Blackbird (50.0%).'
		);
		// A zero month keeps its denominator and its 0.0% share.
		expect(monthCaption(0, 1, 10, 'Stockholm', 'Eurasian Blackbird')).toBe(
			'The 1 bird report counted in Stockholm in October was not identified as Eurasian Blackbird (0.0%).'
		);
		expect(monthCaption(0, 2431, 10, 'Stockholm', 'Eurasian Blackbird')).toBe(
			'Of the 2,431 bird reports counted in Stockholm in October, none were identified as Eurasian Blackbird (0.0%).'
		);
		expect(monthCaption(0, 0, 1, 'Finnmark', 'Eurasian Blackbird')).toBe(
			'No bird reports were counted in Finnmark in January, so no share is available.'
		);
	});

	it('never words a count as a likelihood or frequency', () => {
		const text = [monthCaption(3, 40, 2, 'Troms', 'X'), monthCaption(0, 0, 3, 'Troms', 'X'), monthCaption(0, 5, 3, 'Troms', 'X')]
			.join(' ')
			.toLowerCase();
		expect(text).not.toMatch(/likel|frequen|chance|probab/);
	});

	it('orders the busiest months by reports, ties in calendar order', () => {
		expect(busiestMonths([0, 5, 9, 9, 1, 0, 0, 0, 0, 0, 0, 0])).toEqual([3, 4, 2]);
		expect(busiestMonths(new Array(12).fill(0))).toEqual([]);
	});

	it('keeps a pick only while its region is still offered', () => {
		const offered = [{ code: 'NO-01' }, { code: 'NO-03' }];
		expect(pickedRegion('NO-03', offered)).toBe('NO-03');
		// NO-02 was just queued and left the list: fall back, never submit nothing.
		expect(pickedRegion('NO-02', offered)).toBe('NO-01');
		expect(pickedRegion(undefined, offered)).toBe('NO-01');
		expect(pickedRegion('NO-02', [])).toBe('');
	});

	it('links a region to its row on Hotspots & data', () => {
		expect(externalRegionHref('NO-18')).toBe('/forecast/data#ext-NO-18');
	});

	it('formats a report date with its year, without time-zone drift (td-bb214e)', () => {
		expect(reportDate('2026-10-27')).toBe('Tue, Oct 27, 2026');
		expect(reportDate('2020-11-25')).toBe('Wed, Nov 25, 2020');
	});

	it('words the Latest reports caption for every case (td-bb214e)', () => {
		const base = { regionName: 'Stockholm', basis: null, partialFrom: null } as const;
		const newest = (shown: number) => latestCaption({ ...base, choice: 'newest', shown, total: shown, end: '2026-11-28' });
		expect(newest(0)).toBe("No reports of it stored when Stockholm was loaded. That isn't proof it wasn't there.");
		expect(newest(1)).toBe('The one report stored when Stockholm was loaded.');
		expect(newest(4)).toBe('All 4 reports stored when Stockholm was loaded, newest first.');
		expect(newest(10)).toBe('The 10 newest of all reports stored when Stockholm was loaded.');
		// Invalid coverage: newest only, never an interval.
		expect(latestCaption({ ...base, choice: 60, shown: 3, total: 3, end: null })).toBe(
			'All 3 reports stored when Stockholm was loaded, newest first.'
		);
		const win = (shown: number, total: number) => latestCaption({ ...base, choice: 30, shown, total, end: '2026-11-25' });
		expect(win(0, 0)).toBe("No reports of it in the last 30 days up to Nov 25, 2026. That isn't proof it wasn't there.");
		expect(win(1, 1)).toBe('1 report in the last 30 days up to Nov 25, 2026.');
		expect(win(12, 12)).toBe('12 reports in the last 30 days up to Nov 25, 2026, newest first.');
		expect(win(50, 1127)).toBe('Showing the newest 50 of 1,127 reports in the last 30 days up to Nov 25, 2026.');
		// An omitted anchor: the basis clause directly after the date.
		expect(latestCaption({ ...base, choice: 30, shown: 12, total: 12, end: '2026-11-25', basis: 'retrieved' })).toBe(
			'12 reports in the last 30 days up to Nov 25, 2026 (UTC day retrieved), newest first.'
		);
		expect(latestCaption({ ...base, choice: 30, shown: 2, total: 2, end: '2026-11-25', basis: 'loaded' })).toBe(
			'2 reports in the last 30 days up to Nov 25, 2026 (UTC day loaded), newest first.'
		);
		// Partial coverage, with and without truncation, and empty.
		const part = (shown: number, total: number, basis: 'retrieved' | null = null) =>
			latestCaption({ ...base, choice: 90, shown, total, end: '2026-11-25', basis, partialFrom: '2026-10-01' });
		expect(part(7, 7)).toBe(
			"7 reports from Oct 1, 2026 to Nov 25, 2026, the reports stored; the load doesn't reach back 90 days."
		);
		expect(part(50, 80)).toBe(
			"Showing the newest 50 of 80 reports from Oct 1, 2026 to Nov 25, 2026, the reports stored; the load doesn't reach back 90 days."
		);
		expect(part(0, 0, 'retrieved')).toBe(
			"No reports of it from Oct 1, 2026 to Nov 25, 2026 (UTC day retrieved), the reports stored; the load doesn't reach back 90 days. That isn't proof it wasn't there."
		);
	});

	it('labels a link-less report by what its missing link means (td-bb214e)', () => {
		expect(restrictedLabel('artportalen', 'Artportalen')).toBe('Exact location and sighting link withheld by Artportalen');
		expect(restrictedLabel('artsobs', 'Artsobservasjoner')).toBe('No sighting link available');
	});

	it("words a load's report count by the result's shape (td-bb214e)", () => {
		expect(loadReportCountText({ records: 537056 })).toBe('537,056 reports');
		expect(loadReportCountText({ records: 0 })).toBe('0 reports');
		expect(loadReportCountText({ records: 0, recent: 2 })).toBe('2 recent reports');
		expect(loadReportCountText({ recent: 835 })).toBe('835 recent reports');
		expect(loadReportCountText({ recent: 0 })).toBe('0 recent reports');
	});
});

describe('where and when to look (td-eec7db Phase 4)', () => {
	const m = (june: number, may = 0) => [0, 0, 0, 0, may, june, 0, 0, 0, 0, 0, 0];
	const species = [
		{ code: 'a', name: 'Alpha', seen: true, months: m(5) },
		{ code: 'b', name: 'Beta', seen: false, months: m(0, 9) },
		{ code: 'c', name: 'Gamma', seen: false, months: m(12) },
		{ code: 'd', name: 'Delta', seen: false, months: m(5) }
	];

	it('lists needs only, or every species', () => {
		expect(speciesShown(species, true).map((s) => s.code)).toEqual(['b', 'c', 'd']);
		expect(speciesShown(species, false).map((s) => s.code)).toEqual(['a', 'b', 'c', 'd']);
	});

	it("lists a month's species by reports, ties by name, leaving out the month's absentees", () => {
		expect(speciesInMonth(species, 6).map((s) => s.code)).toEqual(['c', 'a', 'd']);
		expect(speciesInMonth(species, 5).map((s) => s.code)).toEqual(['b']);
		expect(speciesInMonth(species, 1)).toEqual([]);
	});

	it('ranks municipalities by needs or species, for the month or the window', () => {
		const rows = [
			{ name: 'Øksnes', monthSpecies: 9, monthNeeds: 2, species: 20, needs: 15 },
			{ name: 'Bodø', monthSpecies: 5, monthNeeds: 4, species: 30, needs: 10 },
			{ name: 'Andøy', monthSpecies: 5, monthNeeds: 2, species: 20, needs: 15 }
		];
		expect(rankPlaces(rows, true, true, 'nb').map((r) => r.name)).toEqual(['Bodø', 'Andøy', 'Øksnes']);
		expect(rankPlaces(rows, true, false, 'nb').map((r) => r.name)).toEqual(['Øksnes', 'Andøy', 'Bodø']);
		expect(rankPlaces(rows, false, true, 'nb').map((r) => r.name)).toEqual(['Andøy', 'Øksnes', 'Bodø']);
		expect(rankPlaces(rows, false, false, 'nb').map((r) => r.name)).toEqual(['Bodø', 'Andøy', 'Øksnes']);
	});

	it('breaks ties in the source\'s own language order (td-99eebf)', () => {
		const tie = (name: string) => ({ name, monthSpecies: 1, monthNeeds: 1, species: 1, needs: 1 });
		const rows = [tie('Österåker'), tie('Ale'), tie('Åre'), tie('Ängelholm'), tie('Zelda')];
		// Swedish: … Z, Å, Ä, Ö.
		expect(rankPlaces(rows, false, false, 'sv').map((r) => r.name)).toEqual(['Ale', 'Zelda', 'Åre', 'Ängelholm', 'Österåker']);
		// Norwegian: … Z, Æ, Ø, Å (Ä and Ö file with Æ and Ø).
		expect(rankPlaces([tie('Ørsta'), tie('Åsnes'), tie('Zola'), tie('Alta')], false, false, 'nb').map((r) => r.name)).toEqual([
			'Alta',
			'Zola',
			'Ørsta',
			'Åsnes'
		]);
	});

	it('links to the view and the trip planner', () => {
		expect(whereWhenHref('artsobs', 'NO-18')).toBe('/reports/artsobs/NO-18');
		expect(whereWhenHref('artsobs', 'NO-18', { month: 6, place: 'Bodø', view: 'species' })).toBe(
			'/reports/artsobs/NO-18?view=species&place=Bod%C3%B8&month=6'
		);
		// "Every species" from the species card must not hide species already seen (CODEX1 P3).
		expect(whereWhenHref('artsobs', 'NO-18', { month: 6, seen: 'all' })).toBe('/reports/artsobs/NO-18?month=6&seen=all');
		expect(tripPlanHref('Kjerringøy', 67.5, 14.7)).toBe('/trips/plan?place=Kjerring%C3%B8y&lat=67.50000&lng=14.70000');
	});
});

import { topPlaces } from '$server/external-sources/where-when';

describe('topPlaces (CODEX1 R9)', () => {
	it('breaks a tie at the cutoff in the source language, so the same place is always kept', () => {
		const list = [
			{ name: 'Österåker', reports: 5 },
			{ name: 'Åre', reports: 5 },
			{ name: 'Zelda', reports: 5 },
			{ name: 'Ale', reports: 9 },
			{ name: 'Nowhere', reports: 0 }
		];
		expect(topPlaces(list, 3, 'sv').map((p) => p.name)).toEqual(['Ale', 'Zelda', 'Åre']);
		expect(topPlaces(list, 10, 'sv').map((p) => p.name)).toEqual(['Ale', 'Zelda', 'Åre', 'Österåker']);
	});
});
