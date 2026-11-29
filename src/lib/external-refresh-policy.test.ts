import { describe, expect, it } from 'vitest';
import { nextReload, reloadState, type ReloadRegion } from './external-refresh-policy';

const NOW = '2026-11-29T12:00:00.000Z';
const r = (name: string, nextReloadAt: string | null, reloading = false): ReloadRegion => ({ name, nextReloadAt, reloading });

describe('reloadState', () => {
	it('says when, due, reloading, or nothing', () => {
		expect(reloadState(r('A', '2026-12-04T21:24:00.000Z'), NOW)).toEqual({ kind: 'at', at: '2026-12-04T21:24:00.000Z' });
		expect(reloadState(r('A', '2026-11-29T11:59:00.000Z'), NOW)).toEqual({ kind: 'due' });
		expect(reloadState(r('A', NOW), NOW)).toEqual({ kind: 'due' });
		expect(reloadState(r('A', '2026-12-04T21:24:00.000Z', true), NOW)).toEqual({ kind: 'reloading' });
		// A manual load of a region the refresh doesn't cover still shows as reloading.
		expect(reloadState(r('A', null, true), NOW)).toEqual({ kind: 'reloading' });
		expect(reloadState(r('A', null), NOW)).toBeNull();
	});
});

describe('nextReload', () => {
	it('names the region whose time comes first', () => {
		const regions = [r('Nordland', '2026-12-04T22:24:00.000Z'), r('Trøndelag', '2026-12-04T21:24:00.000Z'), r('Agder', null)];
		expect(nextReload(regions, NOW)).toEqual({ name: 'Trøndelag', kind: 'at', at: '2026-12-04T21:24:00.000Z' });
	});

	it('a covered region reloading now wins', () => {
		const regions = [r('Trøndelag', '2026-11-29T10:00:00.000Z'), r('Nordland', '2026-12-04T22:24:00.000Z', true)];
		expect(nextReload(regions, NOW)).toEqual({ name: 'Nordland', kind: 'reloading' });
	});

	it('past its time is due', () => {
		expect(nextReload([r('Trøndelag', '2026-11-29T10:00:00.000Z')], NOW)).toEqual({ name: 'Trøndelag', kind: 'due' });
	});

	it('nothing when the refresh covers no region', () => {
		expect(nextReload([r('Agder', null), r('Oslo', null, true)], NOW)).toBeNull();
		expect(nextReload([], NOW)).toBeNull();
	});
});
