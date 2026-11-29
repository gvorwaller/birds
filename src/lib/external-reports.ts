/**
 * Wording and small helpers for external-source report counts (td-eec7db
 * Phase 3), shared by the server and the pages. The rules: counts of
 * reports, never "likely" or "frequency"; a percentage only in full prose
 * beside its denominator.
 */
export const MONTH_LONG = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
] as const;
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** "What can I see?": needed species shown before "Show all" (td-46fff6). */
export const NEAR_SPECIES_SHOWN = 25;

/** "Oct 2024 – Sep 2026" for an inclusive YYYY-MM-DD window. */
export function windowLabel(start: string, end: string): string {
	const part = (d: string) => `${MONTH_SHORT[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
	return `${part(start)} – ${part(end)}`;
}

/** "reports" with its number: "1 report", "1,204 reports". */
export function reportsText(n: number): string {
	return `${n.toLocaleString('en-US')} report${n === 1 ? '' : 's'}`;
}

/** A share in prose: "1.8%", "under 0.1%". Null without a denominator. */
export function shareText(reports: number, total: number): string | null {
	if (!(total > 0)) return null;
	const pct = (reports / total) * 100;
	if (reports > 0 && pct < 0.1) return 'under 0.1%';
	return `${pct.toFixed(1)}%`;
}

/**
 * The selected month's caption, the one place the share appears. td-bb214e:
 * every branch speaks of the monthly counts, because Latest reports can list
 * a report the counts couldn't identify to species (a rank-less sighting).
 * "The monthly counts identify 142 of the 7,890 bird reports in Nordland in
 * June as Eurasian Blackbird (1.8%)."
 */
export function monthCaption(reports: number, total: number, month: number, regionName: string, speciesName: string): string {
	const name = MONTH_LONG[month - 1];
	const share = shareText(reports, total);
	if (share === null) return `No bird reports were counted in ${regionName} in ${name}, so no share is available.`;
	const totalText = total.toLocaleString('en-US');
	if (reports === 0) {
		return total === 1
			? `The 1 bird report counted in ${regionName} in ${name} was not identified as ${speciesName} (0.0%).`
			: `Of the ${totalText} bird reports counted in ${regionName} in ${name}, none were identified as ${speciesName} (0.0%).`;
	}
	return total === 1
		? `The monthly counts identify the 1 bird report in ${regionName} in ${name} as ${speciesName} (${share}).`
		: `The monthly counts identify ${reports.toLocaleString('en-US')} of the ${totalText} bird reports in ${regionName} in ${name} as ${speciesName} (${share}).`;
}

/** The busiest months by report count, most first (ties keep calendar order). */
export function busiestMonths(months: readonly number[], n = 3): number[] {
	return months
		.map((reports, i) => ({ month: i + 1, reports }))
		.filter((m) => m.reports > 0)
		.sort((a, b) => b.reports - a.reports || a.month - b.month)
		.slice(0, n)
		.map((m) => m.month);
}

/**
 * The region a "Load a region" picker submits: the one picked while it is
 * still offered, else the first offered (CODEX1 F5: a region just queued
 * leaves the list, and a stale pick made the select submit nothing).
 */
export function pickedRegion(picked: string | undefined, offered: readonly { code: string }[]): string {
	return picked && offered.some((r) => r.code === picked) ? picked : (offered[0]?.code ?? '');
}

/** A region's row in Hotspots & data's "Reports from other sources" card. */
export const externalRegionId = (regionCode: string) => `ext-${regionCode}`;
export function externalRegionHref(regionCode: string): string {
	return `/forecast/data#${externalRegionId(regionCode)}`;
}

/**
 * "Tue, Oct 27, 2026" for a YYYY-MM-DD date, without time-zone drift.
 * td-bb214e: with the year, because "10 newest" can span a load's whole window.
 */
export function reportDate(isoDate: string): string {
	const [y, m, d] = isoDate.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: 'UTC'
	});
}

/** "Nov 25, 2026" for a YYYY-MM-DD day, in UTC (the attribution's format). */
export function dayLabel(isoDate: string): string {
	return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString('en-US', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: 'UTC'
	});
}

/** What the species card's Latest reports block says above its rows (td-bb214e). */
export interface LatestCaptionInput {
	/** The window in effect: "newest", or its days. */
	choice: 'newest' | number;
	/** Rows listed. */
	shown: number;
	/** Reports in the window, all of them (day windows only). */
	total: number;
	regionName: string;
	/** The coverage end, YYYY-MM-DD; null when coverage is invalid (newest only). */
	end: string | null;
	/** For an omitted `through`: which day the end came from. */
	basis: 'retrieved' | 'loaded' | null;
	/** The window's first day when the load doesn't reach back the chosen days, else null. */
	partialFrom: string | null;
}

const CAVEAT = "That isn't proof it wasn't there.";

export function latestCaption(i: LatestCaptionInput): string {
	if (i.choice === 'newest' || i.end === null) {
		const where = `stored when ${i.regionName} was loaded`;
		if (i.shown === 0) return `No reports of it ${where}. ${CAVEAT}`;
		if (i.shown === 1) return `The one report ${where}.`;
		if (i.shown < 10) return `All ${i.shown} reports ${where}, newest first.`;
		return `The ${i.shown} newest of all reports ${where}.`;
	}
	const d = i.choice;
	const to = `${dayLabel(i.end)}${i.basis === 'retrieved' ? ' (UTC day retrieved)' : i.basis === 'loaded' ? ' (UTC day loaded)' : ''}`;
	if (i.partialFrom) {
		const span = `from ${dayLabel(i.partialFrom)} to ${to}, the reports stored; the load doesn't reach back ${d} days.`;
		if (i.total === 0) return `No reports of it ${span} ${CAVEAT}`;
		if (i.total > i.shown) return `Showing the newest ${i.shown} of ${reportsText(i.total)} ${span}`;
		return `${reportsText(i.total)} ${span}`;
	}
	const span = `in the last ${d} days up to ${to}`;
	if (i.total === 0) return `No reports of it ${span}. ${CAVEAT}`;
	if (i.total > i.shown) return `Showing the newest ${i.shown} of ${reportsText(i.total)} ${span}.`;
	return i.total === 1 ? `${reportsText(1)} ${span}.` : `${reportsText(i.total)} ${span}, newest first.`;
}

/** The trip planner prefilled at a place (trips/plan reads these params). */
export function tripPlanHref(place: string, lat: number, lon: number): string {
	const p = new URLSearchParams();
	p.set('place', place);
	p.set('lat', lat.toFixed(5));
	p.set('lng', lon.toFixed(5));
	return `/trips/plan?${p.toString()}`;
}

/** The "Where and when to look" view for a source's region (Phase 4). */
export function whereWhenHref(
	sourceId: string,
	regionCode: string,
	opts: { month?: number | null; place?: string | null; view?: 'month' | 'species'; seen?: 'needs' | 'all' } = {}
): string {
	const p = new URLSearchParams();
	if (opts.view === 'species') p.set('view', 'species');
	if (opts.place) p.set('place', opts.place);
	if (opts.month) p.set('month', String(opts.month));
	if (opts.seen === 'all') p.set('seen', 'all');
	const q = p.toString();
	return `/reports/${encodeURIComponent(sourceId)}/${encodeURIComponent(regionCode)}${q ? `?${q}` : ''}`;
}

interface MonthSpecies {
	name: string;
	seen: boolean;
	months: readonly number[];
}

/** The species to list: needs only (not seen) or all of them. */
export function speciesShown<T extends { seen: boolean }>(species: readonly T[], needsOnly: boolean): T[] {
	return needsOnly ? species.filter((s) => !s.seen) : [...species];
}

/** Species reported in a month, most reports first (ties by name). */
export function speciesInMonth<T extends MonthSpecies>(species: readonly T[], month: number): T[] {
	return species
		.filter((s) => s.months[month - 1] > 0)
		.sort((a, b) => b.months[month - 1] - a.months[month - 1] || a.name.localeCompare(b.name));
}

interface PlaceFigures {
	name: string;
	monthSpecies: number;
	monthNeeds: number;
	species: number;
	needs: number;
}

/**
 * Municipalities, most needs (or species) first, for the month or the whole
 * window; ties in the source's own name order (td-99eebf: 'nb', 'sv').
 */
export function rankPlaces<T extends PlaceFigures>(rows: readonly T[], byMonth: boolean, needsOnly: boolean, locale: string): T[] {
	const key = (r: T) => (byMonth ? (needsOnly ? r.monthNeeds : r.monthSpecies) : needsOnly ? r.needs : r.species);
	return [...rows].sort((a, b) => key(b) - key(a) || a.name.localeCompare(b.name, locale));
}

/**
 * td-bb214e: sources whose report has no sighting link only because the
 * connector withheld its details (Artportalen's blurred or protected
 * reports, plan [C1-5]). For any other source a missing link proves nothing.
 */
export const NO_LINK_MEANS_RESTRICTED: ReadonlySet<string> = new Set(['artportalen']);

/** The line a link-less Latest report shows in place of "Sighting ↗". */
export function restrictedLabel(sourceId: string, sourceName: string): string {
	return NO_LINK_MEANS_RESTRICTED.has(sourceId)
		? `Exact location and sighting link withheld by ${sourceName}`
		: 'No sighting link available';
}

/**
 * td-bb214e: a load's report count in Admin → Sources. A release-1 result
 * has `records` and no `recent`; an older one stored every kind, 0 by
 * default, so `records: 0, recent: 2` is an older load that kept 2 recent
 * reports and no records.
 */
export function loadReportCountText(counts: Readonly<Record<string, number | undefined>>): string {
	const recent = counts.recent ?? 0;
	const records = counts.records;
	const recentText = `${recent.toLocaleString('en-US')} recent report${recent === 1 ? '' : 's'}`;
	if (recent > 0 && !records) return recentText;
	if (records !== undefined) return reportsText(records);
	return recentText;
}
