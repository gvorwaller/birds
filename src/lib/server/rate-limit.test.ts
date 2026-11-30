import { describe, expect, it } from 'vitest';
import { GlobalLimit, guardedAttempt, KeyedLimit, Slots, usernameKey } from './rate-limit';

const W = { limit: 3, windowMs: 60_000 };

function fixture(now: { t: number }) {
	const global = new GlobalLimit({ limit: 100, windowMs: 60_000 });
	const perKey = new KeyedLimit(W);
	const slots = new Slots(2);
	const run = (key: string, charge: boolean, work?: () => Promise<void>) =>
		guardedAttempt({
			buckets: [{ limit: global }, { limit: perKey, key }],
			slots,
			waitMs: 50,
			now: () => now.t,
			work: async () => {
				await work?.();
				return { value: 'v', charge };
			}
		});
	return { global, perKey, slots, run };
}

describe('guardedAttempt', () => {
	it('counts failures only: successes never use up the budget', async () => {
		const now = { t: 1_000 };
		const { run } = fixture(now);
		for (let i = 0; i < 10; i++) expect((await run('ann', false)).kind).toBe('done');
		for (let i = 0; i < 3; i++) expect((await run('ann', true)).kind).toBe('done');
		const r = await run('ann', false);
		expect(r).toMatchObject({ kind: 'limited' });
		// Another key is independent.
		expect((await run('bob', true)).kind).toBe('done');
	});

	it('says when to retry, and opens again after the window', async () => {
		const now = { t: 1_000 };
		const { run } = fixture(now);
		for (let i = 0; i < 3; i++) await run('ann', true);
		now.t += 20_000;
		expect(await run('ann', true)).toEqual({ kind: 'limited', retryAfterSec: 40 });
		now.t += 40_000;
		expect((await run('ann', true)).kind).toBe('done');
	});

	it('a busy refusal charges nothing and holds no reservation', async () => {
		const now = { t: 1_000 };
		const { run, slots, perKey } = fixture(now);
		let open!: () => void;
		const gate = new Promise<void>((r) => (open = r));
		const held = [run('x', false, () => gate), run('y', false, () => gate)];
		await Promise.resolve();
		expect(slots.busy).toBe(2);
		// Both slots held past the 50 ms wait: busy, and ann's budget untouched.
		expect(await run('ann', true)).toEqual({ kind: 'busy' });
		open();
		await Promise.all(held);
		expect(slots.busy).toBe(0);
		for (let i = 0; i < 3; i++) expect((await run('ann', true)).kind).toBe('done');
		expect(perKey.size).toBeGreaterThan(0);
	});

	it('queues a burst of valid attempts for the slots instead of refusing them', async () => {
		const now = { t: 1_000 };
		const global = new GlobalLimit({ limit: 100, windowMs: 60_000 });
		const perLink = new KeyedLimit({ limit: 10, windowMs: 60_000 });
		const slots = new Slots(4);
		const join = () =>
			guardedAttempt({
				buckets: [{ limit: global }, { limit: perLink, key: 'duval' }],
				slots,
				waitMs: 2_000,
				now: () => now.t,
				work: async () => {
					await new Promise((r) => setTimeout(r, 5));
					return { value: 'joined', charge: false };
				}
			});
		const results = await Promise.all(Array.from({ length: 25 }, join));
		expect(results.every((r) => r.kind === 'done')).toBe(true);
	});

	it('a refusal by a later bucket releases what earlier buckets reserved', async () => {
		const now = { t: 1_000 };
		const global = new GlobalLimit({ limit: 5, windowMs: 60_000 });
		const perKey = new KeyedLimit({ limit: 1, windowMs: 60_000 });
		const slots = new Slots(4);
		const go = (key: string) =>
			guardedAttempt({
				buckets: [{ limit: global }, { limit: perKey, key }],
				slots,
				waitMs: 50,
				now: () => now.t,
				work: async () => ({ value: null, charge: true })
			});
		expect((await go('ann')).kind).toBe('done'); // global 1, ann 1
		// Two concurrent attempts for ann: the admission check passes for neither
		// once ann is full, so neither touches the global budget.
		expect((await go('ann')).kind).toBe('limited');
		expect((await go('ann')).kind).toBe('limited');
		for (const k of ['b', 'c', 'd', 'e']) expect((await go(k)).kind).toBe('done');
		expect((await go('f')).kind).toBe('limited'); // global exhausted at 5
	});

	it('a full key map never evicts a live key; new keys fall back to the global bucket', async () => {
		const now = { t: 1_000 };
		const perKey = new KeyedLimit({ limit: 1, windowMs: 60_000 }, 2);
		const global = new GlobalLimit({ limit: 100, windowMs: 60_000 });
		const slots = new Slots(4);
		const go = (key: string) =>
			guardedAttempt({
				buckets: [{ limit: global }, { limit: perKey, key }],
				slots,
				waitMs: 50,
				now: () => now.t,
				work: async () => ({ value: null, charge: true })
			});
		await go('a');
		await go('b');
		expect(perKey.size).toBe(2);
		expect((await go('c')).kind).toBe('done'); // no per-key counter for c
		expect(perKey.size).toBe(2);
		expect((await go('a')).kind).toBe('limited'); // a is still tracked
	});

	it('a full wait queue refuses at once (busy, uncharged) and recovers (CODEX1 code #9)', async () => {
		const slots = new Slots(1, 2);
		const holder = await slots.acquire(1_000);
		expect(holder).not.toBeNull();
		const queued = [slots.acquire(5_000), slots.acquire(5_000)];
		expect(slots.waiting).toBe(2);
		// The third waiter is refused immediately, without a timer.
		const t0 = Date.now();
		expect(await slots.acquire(5_000)).toBeNull();
		expect(Date.now() - t0).toBeLessThan(50);
		// Release: the queued two run in turn, and the queue takes arrivals again.
		holder!();
		const a = await queued[0];
		a!();
		const b = await queued[1];
		b!();
		expect(slots.busy).toBe(0);
		expect(slots.waiting).toBe(0);
		const again = await slots.acquire(10);
		expect(again).not.toBeNull();
		again!();
	});

	it('an exception in the work refunds instead of charging (CODEX1 code #10)', async () => {
		const now = { t: 1_000 };
		const { slots } = fixture(now);
		const perKey = new KeyedLimit({ limit: 2, windowMs: 60_000 });
		const go = (work: () => Promise<{ value: null; charge: boolean }>) =>
			guardedAttempt({ buckets: [{ limit: perKey, key: 'ann' }], slots, waitMs: 50, now: () => now.t, work });
		for (let i = 0; i < 5; i++)
			await expect(
				go(async () => {
					throw new Error('db down');
				})
			).rejects.toThrow('db down');
		// After the outage, ann still has her whole failure budget.
		expect((await go(async () => ({ value: null, charge: true }))).kind).toBe('done');
		expect((await go(async () => ({ value: null, charge: true }))).kind).toBe('done');
		expect((await go(async () => ({ value: null, charge: true }))).kind).toBe('limited');
	});

	it('normalises usernames to a bounded key', () => {
		expect(usernameKey('  Gaylon ')).toBe('gaylon');
		expect(usernameKey('x'.repeat(500))).toHaveLength(64);
	});
});
