/**
 * td-4acf1a Slice 1d: actions that change data shared by every account are
 * admin-only, and Settings forms that write an account's own eBird setup are
 * bound to the account the page was drawn for.
 *
 * No database: `$lib/db` and the gallery sync are stubs, so a regressed guard
 * can't empty the restored birds_test cache or rebuild the photo index
 * (CODEX1 code #2). Each test asserts the stub was never reached.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTestEnv } from '$server/testing/test-env';

const db = vi.hoisted(() => ({
	query: vi.fn(async () => {
		throw new Error('test reached the database');
	}),
	withTransaction: vi.fn(async () => {
		throw new Error('test reached the database');
	})
}));
vi.mock('$lib/db', async (orig) => ({ ...(await orig<typeof import('$lib/db')>()), query: db.query, withTransaction: db.withTransaction }));

const gallery = vi.hoisted(() => ({
	syncGallery: vi.fn(async () => ({ total: 0, matched: 0, unmatched: 0 })),
	refreshGalleryIfStale: vi.fn(async () => {}),
	allPhotoLinks: vi.fn(async () => [])
}));
vi.mock('$server/gallery', async (orig) => ({
	...(await orig<typeof import('$server/gallery')>()),
	syncGallery: gallery.syncGallery,
	refreshGalleryIfStale: gallery.refreshGalleryIfStale,
	allPhotoLinks: gallery.allPhotoLinks
}));

// A gallery-enabled ordinary account: the gallery URL check passes, so only
// the role guard stands between it and the shared photo index.
vi.mock('$server/access', async (orig) => ({
	...(await orig<typeof import('$server/access')>()),
	ownerGalleryUrl: vi.fn(async () => 'https://gallery.example/')
}));

loadTestEnv();
const { actions: settings } = await import('./+page.server');
const { actions: photos, load: photosLoad } = await import('../photos/+page.server');

type Act = (e: unknown) => Promise<unknown>;
type Failed = { status: number; data: { error: string } };
const USER = { id: 4242, role: 'user' };

function post(path: string, fields: Record<string, string> = {}) {
	const form = new FormData();
	for (const [k, v] of Object.entries(fields)) form.set(k, v);
	return new Request(`http://localhost${path}`, { method: 'POST', body: form });
}

const unreachable = async () => {
	throw new Error('test reached the database');
};
beforeEach(() => {
	db.query.mockReset().mockImplementation(unreachable);
	db.withTransaction.mockReset().mockImplementation(unreachable);
	gallery.syncGallery.mockClear();
	gallery.refreshGalleryIfStale.mockClear();
});

describe('shared data is admin-only', () => {
	it('flush_cache refuses an ordinary account before touching the cache', async () => {
		const r = (await (settings.flush_cache as Act)({ locals: { user: USER }, request: post('/settings?/flush_cache') })) as Failed;
		expect(r.status).toBe(403);
		expect(r.data.error).toMatch(/Only an admin/);
		expect(db.query).not.toHaveBeenCalled();
	});

	it('Settings gallery sync refuses an ordinary account that has a gallery URL', async () => {
		const r = (await (settings.sync_gallery as Act)({ locals: { user: USER }, request: post('/settings?/sync_gallery') })) as Failed;
		expect(r.status).toBe(403);
		expect(gallery.syncGallery).not.toHaveBeenCalled();
	});

	it('Photos refresh and override refuse an ordinary account that has a gallery URL', async () => {
		const a = (await (photos.refresh as Act)({ locals: { user: USER }, request: post('/photos?/refresh') })) as Failed;
		expect(a.status).toBe(403);
		const b = (await (photos.override as Act)({
			locals: { user: USER },
			request: post('/photos?/override', { source_name: 'x', species: 'amecro' })
		})) as Failed;
		expect(b.status).toBe(403);
		expect(gallery.syncGallery).not.toHaveBeenCalled();
		expect(db.query).not.toHaveBeenCalled();
	});
});

describe('opening Photos (CODEX1 re-review #6)', () => {
	it("only an admin's visit refreshes the shared photo index; others read the cache", async () => {
		db.query.mockImplementation(async () => ({ rows: [], rowCount: 0 }) as never);
		await photosLoad({ locals: { user: USER, scopeId: USER.id } } as never);
		expect(gallery.refreshGalleryIfStale).not.toHaveBeenCalled();
		const admin = { id: 4243, role: 'admin' };
		await photosLoad({ locals: { user: admin, scopeId: admin.id } } as never);
		expect(gallery.refreshGalleryIfStale).toHaveBeenCalledTimes(1);
	});
});

describe('Settings forms are bound to the account they were drawn for (CODEX1 code #3)', () => {
	const stale = { accountId: '999999' };
	const cases: [string, Record<string, string>][] = [
		['save_api_key', { api_key: 'k', ...stale }],
		['save_login', { ebird_username: 'u', ebird_password: 'p', ...stale }],
		['clear_api_key', stale],
		['clear_login', stale],
		['sync_lifelist', stale],
		['import_csv', stale],
		['save_home', { home_lat: '1', home_lon: '1', ...stale }],
		// CODEX1 re-review #3: reading the key, contacting eBird, saving a device.
		['reveal_api_key', stale],
		['test_login', stale],
		// CODEX1 round 3: radius, alerts and the push devices.
		['save_radius', { near_me_radius_km: '25', ...stale }],
		['save_alerts', { enabled: '1', radius_km: '25', ...stale }],
		['remove_push_sub', { device_key: '0123456789abcdef', ...stale }],
		['test_push', stale],
		['save_push_sub', { subscription: '{"endpoint":"https://fcm.googleapis.com/fcm/send/x","keys":{"p256dh":"p","auth":"a"}}', device_label: 'x', ...stale }]
	];
	for (const [name, fields] of cases) {
		it(`${name} from a stale tab is refused and writes nothing`, async () => {
			const r = (await (settings[name] as Act)({ locals: { user: USER }, request: post(`/settings?/${name}`, fields) })) as Failed;
			expect(r.status).toBe(409);
			expect(r.data.error).toMatch(/Your account changed/);
			expect(db.query).not.toHaveBeenCalled();
		});
	}

	it('a form with no account at all is refused too', async () => {
		const r = (await (settings.save_api_key as Act)({ locals: { user: USER }, request: post('/settings?/save_api_key', { api_key: 'k' }) })) as Failed;
		expect(r.status).toBe(409);
		expect(db.query).not.toHaveBeenCalled();
	});
});
