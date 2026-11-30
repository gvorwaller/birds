/**
 * td-4acf1a (CODEX1 code #8): the stdout perf line never carries a trip
 * field-sheet token, whatever spelling of the path reached the route. The
 * router decodes the path, so `/sh%61re/trip/<token>` is the share route too;
 * the log uses the resolved route, then redactPath on decoded segments.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$server/session', () => ({ validateSession: vi.fn(), SESSION_COOKIE_NAME: 's' }));
vi.mock('$server/access', () => ({ scopeOwnerId: vi.fn() }));
vi.mock('$env/dynamic/private', () => ({ env: {} }));
// dev: every request writes its perf line, not only slow ones.
vi.mock('$app/environment', () => ({ building: false, dev: true, browser: false, version: 'test' }));

import { handle, loggedPath } from './hooks.server';

const TOKEN = 'Mk7_-zyxwvutsrqponmlkjihgfedcba9876543210QP';

afterEach(() => vi.restoreAllMocks());

async function perfLineFor(path: string, routeId: string | null): Promise<string> {
	const log = vi.spyOn(console, 'log').mockImplementation(() => {});
	const url = new URL(`http://localhost${path}`);
	const event = {
		url,
		route: { id: routeId },
		request: new Request(url),
		locals: { user: { id: 2, role: 'user' }, scopeId: 2 },
		cookies: { get: () => undefined }
	};
	const resolve = vi.fn(async () => new Response('sheet', { headers: { 'content-type': 'text/plain' } }));
	const response = await handle({ event, resolve } as unknown as Parameters<typeof handle>[0]);
	await response.text();
	await new Promise((r) => setTimeout(r, 10));
	const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('perf '));
	log.mockRestore();
	expect(lines).toHaveLength(1);
	return lines[0];
}

describe('perf line', () => {
	it('plain and encoded spellings of a share path both log the redacted route', async () => {
		for (const path of [`/share/trip/${TOKEN}`, `/sh%61re/trip/${TOKEN}`, `/share/%74rip/${TOKEN}`]) {
			const line = await perfLineFor(path, '/share/trip/[token]');
			expect(line, path).toContain('path=/share/trip/redacted ');
			expect(line, path).not.toContain(TOKEN);
		}
	});

	it('without a resolved route, the decoded-segment redaction still applies', async () => {
		const line = await perfLineFor(`/sh%61re/trip/${TOKEN}`, null);
		expect(line).not.toContain(TOKEN);
	});

	it('loggedPath leaves other routes as they are', () => {
		expect(loggedPath({ url: new URL('http://localhost/trips/7'), route: { id: '/trips/[id]' } })).toBe('/trips/7');
	});
});
