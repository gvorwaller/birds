import { describe, expect, it } from 'vitest';
import { redactPath } from './redact-path';
import { pathOrNull } from './client-stalls';

const TOKEN = 'Xy3_-abcdefghijklmnopqrstuvwxyz0123456789AB';

describe('redactPath', () => {
	it('blanks a trip field-sheet token and keeps the rest', () => {
		expect(redactPath(`/share/trip/${TOKEN}`)).toBe('/share/trip/redacted');
		expect(redactPath(`/share/trip/${TOKEN}/sheet.pdf`)).toBe('/share/trip/redacted/sheet.pdf');
	});
	it('drops any fragment, so an account-link token never survives', () => {
		expect(redactPath(`/join#t=${TOKEN}`)).toBe('/join');
		expect(redactPath(`/invite#t=${TOKEN}`)).toBe('/invite');
	});
	it('catches encoded spellings the router would decode (CODEX1 code #8)', () => {
		expect(redactPath(`/sh%61re/trip/${TOKEN}`)).toBe('/share/trip/redacted');
		expect(redactPath(`/share/%74rip/${TOKEN}`)).toBe('/share/trip/redacted');
		expect(redactPath(`/share%2Ftrip%2F${TOKEN}`)).toBe('/share/trip/redacted');
		expect(redactPath(`//share//trip/${TOKEN}/`)).toBe('/share/trip/redacted');
		expect(redactPath(`/share/trip/${TOKEN}?x=1`)).toBe('/share/trip/redacted?x=1');
	});
	it('a path that cannot be decoded is dropped whole', () => {
		expect(redactPath(`/share/trip/%E0%A4%A/${TOKEN}`)).toBe('/redacted');
		expect(pathOrNull(`/sh%61re/trip/${TOKEN}`)).toBe('/share/trip/redacted');
	});
	it('leaves ordinary paths alone', () => {
		for (const p of ['/', '/share', '/share/', '/trips/12', '/species/amerob', '/settings?tab=users'])
			expect(redactPath(p)).toBe(p);
	});
	it('applies to stall-report paths (pathOrNull), browser and server side', () => {
		expect(pathOrNull(`/share/trip/${TOKEN}`)).toBe('/share/trip/redacted');
		expect(pathOrNull('/trips/12')).toBe('/trips/12');
	});
});
