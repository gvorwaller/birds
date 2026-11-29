/**
 * The Norway cards' wording rules (td-eec7db Phase 3), checked on the
 * server-rendered markup: report counts in the month cells, the share only
 * in the selected month's caption, never "likely"/"frequency", attribution
 * everywhere, and "no reports" never worded as absence.
 */
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import ExternalSpeciesCard from './ExternalSpeciesCard.svelte';
import ExternalSourcesCard from './ExternalSourcesCard.svelte';
import type { ExternalOverviewSource, ExternalSpeciesCard as Card } from '$server/external-sources/reports';

const source = {
	id: 'artsobs',
	name: 'Artsobservasjoner',
	publisher: 'Norwegian Biodiversity Information Centre (Artsdatabanken)',
	license: 'CC BY 4.0',
	licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
	citation: 'Test citation',
	doi: null,
	attribution: 'Reports from Artsobservasjoner (Norwegian Biodiversity Information Centre), CC BY 4.0',
	homepage: 'https://www.artsobservasjoner.no/',
	countryName: 'Norway',
	regionLink: null,
	storeObservers: true,
	locale: 'nb',
	termsUrl: null
};
const published = {
	loadId: '00000000-0000-0000-0000-000000000001',
	windowStart: '2024-10-01',
	windowEnd: '2026-09-30',
	retrievedAt: '2026-10-28T00:04:31.000Z',
	finishedAt: '2026-10-28T00:13:19.000Z',
	through: null as string | null,
	coverage: { kind: 'omitted', end: '2026-10-28', basis: 'retrieved' } as Card['published'] extends infer P
		? P extends { coverage: infer C }
			? C
			: never
		: never,
	pinsChecked: true
};

function card(over: Partial<Card> = {}): Card {
	return {
		source,
		published,
		active: null,
		failed: null,
		queueable: true,
		months: [10, 12, 30, 90, 142, 120, 60, 40, 20, 15, 8, 5],
		monthTotals: [8250, 6567, 10928, 19714, 32195, 18897, 11793, 9841, 11847, 10024, 5255, 3215],
		month: 5,
		places: [{ name: 'Bodø', reports: 40 }],
		placesScope: 'month',
		latest: [
			{
				id: '1',
				observedOn: '2026-10-20',
				count: 3,
				locality: 'Skogsøy',
				place: 'Nesna',
				lat: 66.2,
				lon: 13.0,
				url: 'https://www.artsobservasjoner.no/Sighting/1',
				observer: 'Observer A, Observer B',
				restricted: false,
				coarse: false,
				municipality: 'Nesna'
			},
			{
				id: '2',
				observedOn: '2026-10-19',
				count: null,
				locality: 'Fjellet',
				place: null,
				lat: null,
				lon: null,
				url: 'https://www.artsobservasjoner.no/Sighting/2',
				observer: null,
				restricted: false,
				coarse: false,
				municipality: null
			}
		],
		latestChoice: 'newest',
		latestControls: true,
		latestTotal: 2,
		latestPartialFrom: null,
		...over
	};
}

function speciesCard(c: Card, canLoad = true) {
	return render(ExternalSpeciesCard, {
		props: {
			cards: [c],
			speciesName: 'Willow Ptarmigan',
			regionCode: 'NO-18',
			regionName: 'Nordland',
			canLoad,
			monthHref: (m: number) => `?species=wilpta&region=NO-18&month=${m}`,
			latestHref: (ch: string | number) => `?species=wilpta&region=NO-18${ch === 'newest' ? '' : `&latest=${ch}`}`,
			formParams: [
				['species', 'wilpta'],
				['region', 'NO-18']
			] as [string, string][],
			actionHref: (name: string) => `?species=wilpta&region=NO-18&/${name}`
		}
	}).body;
}

// Svelte's hydration markers are comments: strip them first, so text that
// runs together in the browser runs together here too (AGY4 code review F1).
const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('ExternalSpeciesCard', () => {
	it('shows counts in the cells and the share only in the caption', () => {
		const body = speciesCard(card());
		const strip = body.slice(body.indexOf('class="strip'), body.indexOf('class="caption'));
		expect(strip).not.toContain('%');
		expect(strip).toContain('>142<');
		expect(strip).toContain('aria-current="true"');
		expect(strip).toContain('href="?species=wilpta&amp;region=NO-18&amp;month=6"');
		expect(text(body)).toContain(
			'The monthly counts identify 142 of the 32,195 bird reports in Nordland in May as Willow Ptarmigan (0.4%).'
		);
		expect(text(body).match(/%/g)?.length).toBe(1);
	});

	it('never uses likelihood words and always carries the attribution', () => {
		const t = text(speciesCard(card())).toLowerCase();
		expect(t).not.toMatch(/\blikel|\bprobab/);
		// "frequency" appears only in the disclaimer that this is NOT one.
		expect(t.match(/frequenc/g)?.length).toBe(2);
		expect(t).toContain('not checklist frequency or the chance of seeing this bird');
		expect(t).toContain('reports from artsobservasjoner (norwegian biodiversity information centre), cc by 4.0');
		expect(t).toContain('oct 2024 – sep 2026');
	});

	it('gives a coordinate map and Add to trip only to a precise report', () => {
		const body = speciesCard(card());
		expect(body).toContain('/trips/plan?place=Sk');
		expect(body.match(/Add to trip/g)?.length).toBe(1);
		expect(body).toContain('Observer A, Observer B');
		// The municipality is added once, only when the locality doesn't name it.
		expect(text(body)).toContain('Skogsøy, Nesna');
		expect(text(render(ExternalSpeciesCard, {
			props: {
				cards: [card({ latest: [{ ...card().latest[0], locality: 'Finneset, Kabelvåg, Vågan, No', place: 'Vågan' }] })],
				speciesName: 'X', regionCode: 'NO-18', regionName: 'Nordland', canLoad: false, monthHref: () => '?', latestHref: () => '?'
			}
		}).body)).toContain('Finneset, Kabelvåg, Vågan, No Observer A');
		expect(body).toContain('href="https://www.artsobservasjoner.no/Sighting/2"');
		// The imprecise one is searched by name: locality, region, country.
		expect(body).toContain(encodeURIComponent('Fjellet, Nordland, Norway'));
	});

	it('never words no reports as absence', () => {
		const t = text(speciesCard(card({ months: new Array(12).fill(0), places: [], latest: [], latestTotal: 0 })));
		expect(t).toContain('The monthly counts for Nordland in Oct 2024 – Sep 2026 include no reports identified as Willow Ptarmigan.');
		expect(t).toContain("this doesn't mean it isn't there");
		expect(t).not.toContain('still appear under Latest reports');
		expect(t).toContain("No reports of it stored when Nordland was loaded. That isn't proof it wasn't there.");
		expect(t).not.toMatch(/not present|absent|doesn't occur/i);
	});

	it('shows the latest reports even with none in the window (CODEX1 F1)', () => {
		const t = text(speciesCard(card({ months: new Array(12).fill(0), places: [] })));
		expect(t).toContain('The monthly counts for Nordland in Oct 2024 – Sep 2026 include no reports identified as Willow Ptarmigan.');
		// td-bb214e: the pointer appears only with visible Latest rows.
		expect(t).toContain("it isn't there. Reports of it still appear under Latest reports below.");
		expect(t).toContain('Latest reports');
		expect(t).toContain('Sighting ↗');
		expect(t).not.toContain('Where in');
	});

	it('says a month with only county-level reports has no municipality detail (CODEX1 F4)', () => {
		const months = [0, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0];
		const t = text(speciesCard(card({ months, month: 5, places: [], placesScope: 'month' })));
		expect(t).toContain('The monthly counts identify 7 of the 32,195 bird reports in Nordland in May as Willow Ptarmigan');
		expect(t).toContain('The monthly counts place its May reports only at county level');
		expect(t).not.toContain('have no reports of it in May');
	});

	it('offers a load when the region is not loaded, but not to a viewer', () => {
		const unloaded = card({ published: null, months: null, monthTotals: null, places: [], latest: [] });
		expect(text(speciesCard(unloaded))).toContain('Load Artsobservasjoner reports for Nordland');
		expect(speciesCard(unloaded, false)).not.toContain('<form');
	});

	it('offers no load for a region not open for loading, and says so (td-99eebf)', () => {
		const closed = card({ published: null, months: null, monthTotals: null, places: [], latest: [], queueable: false });
		const h = speciesCard(closed);
		expect(text(h)).toContain("Loading Artsobservasjoner reports for Nordland isn't open yet.");
		expect(h).not.toContain('<form');
		// td-bb214e: a published closed county offers the Window choice, never a load.
		const pub = speciesCard(card({ queueable: false }));
		expect(pub).toContain('name="latest"');
		expect(pub).not.toContain('Reload Nordland');
		expect(pub).not.toContain('method="POST"');
	});

	it('offers the Window choice like the home page, with the choice selected (td-bb214e)', () => {
		const h = speciesCard(card({ latestChoice: 60, latestTotal: 2 }));
		expect(h).toMatch(/<label[^>]*>\s*<span[^>]*>Window<\/span>\s*<select name="latest"/);
		for (const label of ['10 newest', 'Last 14 days', 'Last 30 days', 'Last 60 days', 'Last 90 days']) expect(h).toContain(label);
		expect(h).toMatch(/<option value="60" selected/);
		expect(h).toContain('action="#ext-reports-artsobs"');
		expect(h).toMatch(/<noscript><button type="submit" class="secondary[^"]*">Show<\/button><\/noscript>/);
		// Hidden inputs for every content parameter but latest.
		expect(h).toContain('<input type="hidden" name="species" value="wilpta"');
		expect(h).not.toContain('type="hidden" name="latest"');
		// The Reload POST keeps the page's parameters.
		expect(h).toContain('action="?species=wilpta&amp;region=NO-18&amp;/queueExternalLoad"');
		expect(text(h)).toContain('2 reports in the last 60 days up to Oct 28, 2026 (UTC day retrieved), newest first.');
	});

	it('shows each row with its year (td-bb214e)', () => {
		const t = text(speciesCard(card()));
		expect(t).toContain('Tue, Oct 20, 2026');
		const old = text(speciesCard(card({ latest: [{ ...card().latest[0], observedOn: '2020-11-25' }, { ...card().latest[1], observedOn: '2026-11-25' }] })));
		expect(old).toContain('Wed, Nov 25, 2020');
		expect(old).toContain('Wed, Nov 25, 2026');
	});

	it('lists a restricted report with date, count and its public place only (td-bb214e)', () => {
		const restricted = {
			id: 'n0',
			observedOn: '2026-10-21',
			count: 2,
			locality: null,
			place: 'Stockholms län',
			lat: null,
			lon: null,
			url: null,
			observer: null,
			restricted: true,
			coarse: true,
			municipality: null
		};
		const se = { ...source, id: 'artportalen', name: 'Artportalen', countryName: 'Sweden' };
		const h = render(ExternalSpeciesCard, {
			props: {
				cards: [card({ source: se, latest: [restricted, { ...restricted, id: 'n1', place: 'Solna', municipality: 'Solna' }] })],
				speciesName: 'Mallard',
				regionCode: 'SE-AB',
				regionName: 'Stockholm',
				canLoad: false,
				monthHref: () => '?',
				latestHref: () => '?'
			}
		}).body;
		const t = text(h);
		expect(t).toContain('Exact location and sighting link withheld by Artportalen');
		expect(t).toContain('Stockholms län');
		expect(h).not.toContain('Sighting ↗');
		expect(h).not.toContain('Add to trip');
		// A county-level row searches the county once, never "Stockholms län, Stockholms län".
		expect(h).toContain(`href="https://www.google.com/maps/search/?api=1&amp;query=${encodeURIComponent('Stockholm, Sweden')}"`);
		expect(h).toContain(encodeURIComponent('Solna, Stockholm, Sweden'));
	});

	it('never points the map at the site for a load whose points are unchecked (td-bb214e)', () => {
		const coarse = { ...card().latest[0], lat: null, lon: null, coarse: true, locality: 'Skogsøy fyr', municipality: 'Nesna' };
		const h = speciesCard(card({ latest: [coarse] }));
		expect(h).not.toContain('Add to trip');
		expect(h).toContain(encodeURIComponent('Nesna, Nordland, Norway'));
		expect(h).not.toContain(encodeURIComponent('Skogsøy fyr'));
		expect(text(h)).toContain('Skogsøy fyr');
	});

	it('offers no Window and shows only the newest for an invalid coverage end (td-bb214e)', () => {
		const bad = { ...published, coverage: { kind: 'invalid' as const, end: null } };
		const h = speciesCard(card({ published: bad, latestControls: false, latestChoice: 'newest' }));
		expect(h).not.toContain('name="latest"');
		expect(text(h)).toContain('All 2 reports stored when Nordland was loaded, newest first.');
		expect(text(h)).not.toMatch(/up to|reports through/);
	});

	it('scopes every count-derived sentence to the monthly counts (td-bb214e)', () => {
		const sept = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
		const totals = [0, 0, 0, 0, 0, 0, 0, 0, 3, 1, 0, 0];
		const oct = text(speciesCard(card({ months: sept, monthTotals: totals, month: 10, places: [], placesScope: 'window' })));
		expect(oct).toContain('The 1 bird report counted in Nordland in October was not identified as Willow Ptarmigan (0.0%).');
		expect(oct).toContain('The monthly counts have no reports of it in October.');
		expect(oct).not.toContain('These are the municipalities');
		expect(oct).toContain('The monthly counts place every report of it only at county level.');
		expect(oct).toContain('1 report of Willow Ptarmigan in the monthly counts for Nordland');
		expect(oct).toContain('Tue, Oct 20, 2026');
		const withPlaces = text(speciesCard(card({ months: sept, monthTotals: totals, month: 10, placesScope: 'window' })));
		expect(withPlaces).toContain('The monthly counts have no reports of it in October. These are the municipalities with the most counted reports across the whole window.');
	});

	it('says a load is in progress instead of offering another', () => {
		const t = text(speciesCard(card({ active: { status: 'running', done: 3, total: 30, phase: 'fetching' } })));
		expect(t).toContain('Loading now.');
		expect(t).not.toContain('Reload Nordland');
	});
});

describe('ExternalSourcesCard', () => {
	const overview: ExternalOverviewSource[] = [
		{
			source,
			country: { code: 'NO', name: 'Norway' },
			regions: [
				{
					code: 'NO-18',
					name: 'Nordland',
					link: null,
					published: { ...published, reports: 148526, species: 298, places: 41, monthTotals: new Array(12).fill(100) },
					active: null,
					failed: null,
					observers: [{ rank: 1, observer: 'Observer A', days: 300, species: 250, localities: 80, reports: 9000 }],
					queueable: true
				},
				{ code: 'NO-19', name: 'Troms', link: null, published: null, active: null, failed: null, observers: [], queueable: true },
				{
					code: 'NO-20',
					name: 'Finnmark',
					link: null,
					published: null,
					active: null,
					failed: { at: '2026-10-28T00:00:00.000Z', error: 'Artskart answered 503' },
					observers: [],
					queueable: true
				}
			]
		}
	];

	it('lists loaded and failed regions, birders by days, and offers the rest in one picker', () => {
		const body = render(ExternalSourcesCard, { props: { overview, canLoad: true } }).body;
		// AGY4 code review F1: a space before the separator when a finish date follows.
		expect(text(body)).toMatch(/Oct 2024 – Sep 2026(?:&nbsp;|\s)· loaded /);
		expect(text(body)).not.toContain('2026· loaded');
		const t = text(body);
		expect(body).toContain('id="ext-NO-18"');
		expect(t).toContain('148,526 reports · 298 species');
		expect(t).toContain('Most active birders (1)');
		expect(t).toContain('Ranked by days with reports');
		expect(t).toContain('Last load failed: Artskart answered 503');
		expect(t).toContain('Try again');
		// Troms is not loaded: only in the picker.
		expect(body).not.toContain('id="ext-NO-19"');
		expect(body).toContain('<option value="NO-19"');
		expect(t).toContain('1 of 3 regions loaded');
		expect(t).not.toMatch(/\blikel|\bprobab/i);
	});

	it('shows a refusal that names no region under the picker (CODEX1 F5)', () => {
		const t = text(
			render(ExternalSourcesCard, {
				props: { overview, canLoad: true, result: { externalError: 'Pick a source and a region.', regionCode: null } }
			}).body
		);
		expect(t).toContain('Pick a source and a region.');
	});

	it('shows no forms to a viewer and says when it could not read', () => {
		expect(render(ExternalSourcesCard, { props: { overview, canLoad: false } }).body).not.toContain('<form');
		expect(text(render(ExternalSourcesCard, { props: { overview: null, canLoad: true } }).body)).toContain(
			"Couldn't read the reports from other sources."
		);
	});
});

describe('ExternalSpeciesSummary keeps the Latest window in its county links (td-bb214e)', () => {
	it('carries latest=60 and leaves the default out', async () => {
		const { default: Summary } = await import('./ExternalSpeciesSummary.svelte');
		const summaries = [
			{
				source: { id: 'artportalen', name: 'Artportalen', attribution: 'A', license: 'CC0', licenseUrl: 'https://x', homepage: 'https://x' },
				country: 'SE',
				regions: [{ regionCode: 'SE-AB', regionName: 'Stockholm', reports: 12, months: new Array(12).fill(1), windowStart: '2025-10-01', windowEnd: '2026-09-30' }]
			}
		];
		const props = { summaries, speciesCode: 'mallar3', speciesName: 'Mallard' };
		expect(render(Summary, { props: { ...props, latest: '60' } }).body).toContain('href="/forecast/species?species=mallar3&amp;region=SE-AB&amp;latest=60"');
		expect(render(Summary, { props }).body).toContain('href="/forecast/species?species=mallar3&amp;region=SE-AB"');
	});
});
