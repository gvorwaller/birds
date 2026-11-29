/**
 * td-bb214e: the one rule for the last day a published external load covers
 * ("coverageEnd"). Used by finish, the cutover checks and the species card,
 * so the Latest reports windows, the record-date check and the captions
 * always agree. Plan: docs/2026-11-28-latest-reports-from-records-plan-CC.md
 * → "One coverage end for every load".
 *
 * - ceiling = the earlier of the UTC days of retrieved_at and finished_at.
 * - An explicit `through` (a real calendar day) is valid only when
 *   window_end < through ≤ ceiling; it is then the coverage end.
 * - An omitted `through` (absent or JSON null) is valid when
 *   window_end < ceiling; the ceiling is then the coverage end, and `basis`
 *   says which day it came from (a tie counts as the retrieval day).
 * - Anything else, including a missing retrieved_at or finished_at, or a
 *   present but unparseable `through`, is invalid: the card then shows only
 *   the 10 newest reports and never an interval.
 */

export type CoverageBasis = 'retrieved' | 'loaded';

export type Coverage =
	| { kind: 'through'; end: string }
	| { kind: 'omitted'; end: string; basis: CoverageBasis }
	| { kind: 'invalid'; end: null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day as YYYY-MM-DD (2026-02-31 is not), else null. */
export function calendarDay(v: unknown): string | null {
	if (typeof v !== 'string' || !DAY.test(v)) return null;
	const d = new Date(`${v}T00:00:00Z`);
	return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** The UTC day of a timestamp, or null when there is none. */
export function utcDay(t: Date | string | null | undefined): string | null {
	if (t === null || t === undefined) return null;
	const d = t instanceof Date ? t : new Date(t);
	return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

export interface CoverageInput {
	/** YYYY-MM-DD, the last day of the load's complete months. */
	windowEnd: string;
	/** The snapshot's `through` exactly as stored: absent, null, or a value. */
	through: unknown;
	/** True when the snapshot has a `through` key at all (a JSON null counts as omitted). */
	hasThrough: boolean;
	retrievedAt: Date | string | null | undefined;
	finishedAt: Date | string | null | undefined;
}

export function coverageOf(i: CoverageInput): Coverage {
	const invalid: Coverage = { kind: 'invalid', end: null };
	const retrievalDay = utcDay(i.retrievedAt);
	const finishDay = utcDay(i.finishedAt);
	if (!retrievalDay || !finishDay || !calendarDay(i.windowEnd)) return invalid;
	const ceiling = retrievalDay <= finishDay ? retrievalDay : finishDay;
	if (i.hasThrough && i.through !== null) {
		const through = calendarDay(i.through);
		if (!through) return invalid;
		return i.windowEnd < through && through <= ceiling ? { kind: 'through', end: through } : invalid;
	}
	if (!(i.windowEnd < ceiling)) return invalid;
	return { kind: 'omitted', end: ceiling, basis: ceiling === retrievalDay ? 'retrieved' : 'loaded' };
}

/** Coverage from a stored source snapshot (any JSON object, or null). */
export function coverageFromSnapshot(
	windowEnd: string,
	snapshot: Record<string, unknown> | null,
	retrievedAt: Date | string | null | undefined,
	finishedAt: Date | string | null | undefined
): Coverage {
	const hasThrough = !!snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'through');
	return coverageOf({ windowEnd, through: hasThrough ? snapshot!.through : undefined, hasThrough, retrievedAt, finishedAt });
}

/** YYYY-MM-DD plus n days (n may be negative). */
export function addDaysIso(day: string, n: number): string {
	const d = new Date(`${day}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}
