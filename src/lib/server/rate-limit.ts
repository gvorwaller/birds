/**
 * Sign-in and account-link throttling (td-4acf1a, plan Slice 1b).
 *
 * In-memory, for the single web process (PM2 runs one). A restart clears
 * every bucket; that is accepted. Nothing is keyed by IP or by a forwarded
 * header: behind Cloudflare and nginx neither is trustworthy here.
 *
 * What is counted is FAILED work only. An attempt (`guardedAttempt`):
 *   1. is refused at once, uncharged, when any of its buckets is already
 *      exhausted (the cheap admission check: global buckets first, before a
 *      key built from user input is ever allocated);
 *   2. waits, bounded, for one of the shared argon2 slots, and is refused as
 *      `busy` (uncharged) if none frees up in time;
 *   3. only then reserves one unit in every bucket, all or nothing;
 *   4. runs the expensive work;
 *   5. refunds its reservations if the work succeeded (or never checked a
 *      password), within the same window.
 * So a burst of valid sign-ups queues for the slots instead of filling a
 * failure budget before any of them has a chance to succeed.
 */

export interface Window {
	limit: number;
	windowMs: number;
}

interface Count {
	n: number;
	start: number;
}

/** A fixed-window counter for one key. */
class Counter {
	private c: Count = { n: 0, start: Number.NEGATIVE_INFINITY };
	constructor(private readonly w: Window) {}

	private roll(now: number): Count {
		if (now - this.c.start >= this.w.windowMs) this.c = { n: 0, start: now };
		return this.c;
	}
	exhausted(now: number): boolean {
		return this.roll(now).n >= this.w.limit;
	}
	retryAfterSec(now: number): number {
		return Math.max(1, Math.ceil((this.c.start + this.w.windowMs - now) / 1000));
	}
	/** Takes one unit; returns a refund that only undoes it within the same window. */
	take(now: number): () => void {
		const c = this.roll(now);
		c.n += 1;
		return () => {
			if (this.c === c && c.n > 0) c.n -= 1;
		};
	}
	idle(now: number): boolean {
		return now - this.c.start >= this.w.windowMs || this.c.n === 0;
	}
}

/** One global counter: never evicted, so an attacker can't push it out. */
export class GlobalLimit {
	private readonly counter: Counter;
	constructor(w: Window) {
		this.counter = new Counter(w);
	}
	/** @internal for guardedAttempt */
	counterFor(): Counter {
		return this.counter;
	}
}

/**
 * Per-key counters (a username, a link). Capped at `maxKeys`: when full and
 * no idle key can be dropped, a new key gets no per-key counter at all and
 * is limited by the global bucket alone — a live key is never evicted.
 */
export class KeyedLimit {
	private readonly counters = new Map<string, Counter>();
	constructor(
		private readonly w: Window,
		private readonly maxKeys = 5000
	) {}

	/** @internal for guardedAttempt. `create`: allocate a counter for a new key. */
	counterFor(key: string, now: number, create: boolean): Counter | null {
		const k = key.slice(0, 64);
		const found = this.counters.get(k);
		if (found || !create) return found ?? null;
		if (this.counters.size >= this.maxKeys) {
			for (const [old, c] of this.counters) if (c.idle(now)) this.counters.delete(old);
			if (this.counters.size >= this.maxKeys) return null;
		}
		const c = new Counter(this.w);
		this.counters.set(k, c);
		return c;
	}
	/** @internal tests */
	get size(): number {
		return this.counters.size;
	}
}

/** The argon2 slots shared by sign-in, join, link redemption and password change. */
export class Slots {
	private inUse = 0;
	private readonly waiters: Array<() => void> = [];
	/**
	 * `maxWaiting` bounds the queue as well as the work (CODEX1 code #9): past
	 * it, an arrival is refused at once (busy, uncharged) instead of holding
	 * its request and a timer for the whole wait. 64 keeps a club-sized burst
	 * (25 people joining at once) well inside.
	 */
	constructor(
		private readonly max: number,
		private readonly maxWaiting = 64
	) {}

	/** Resolves to a release function, or null when no slot freed up within `waitMs` (or the queue is full). */
	acquire(waitMs: number): Promise<(() => void) | null> {
		const release = () => {
			const next = this.waiters.shift();
			if (next) next();
			else this.inUse -= 1;
		};
		if (this.inUse < this.max) {
			this.inUse += 1;
			return Promise.resolve(once(release));
		}
		if (this.waiters.length >= this.maxWaiting) return Promise.resolve(null);
		return new Promise((resolve) => {
			const grant = () => {
				clearTimeout(timer);
				resolve(once(release));
			};
			const timer = setTimeout(() => {
				const i = this.waiters.indexOf(grant);
				if (i >= 0) this.waiters.splice(i, 1);
				resolve(null);
			}, waitMs);
			this.waiters.push(grant);
		});
	}
	/** @internal tests */
	get busy(): number {
		return this.inUse;
	}
	/** @internal tests */
	get waiting(): number {
		return this.waiters.length;
	}
}

function once(f: () => void): () => void {
	let done = false;
	return () => {
		if (done) return;
		done = true;
		f();
	};
}

export type Bucket = { limit: GlobalLimit } | { limit: KeyedLimit; key: string };

export type AttemptOutcome<T> =
	| { kind: 'limited'; retryAfterSec: number }
	| { kind: 'busy' }
	| { kind: 'done'; value: T };

/**
 * Run `work` under the buckets and a slot. `work` returns its value and
 * whether to charge the attempt (`charge: true` only for a real failure,
 * e.g. a wrong password). Global buckets must come first in `buckets`.
 */
export async function guardedAttempt<T>(opts: {
	buckets: Bucket[];
	slots: Slots;
	waitMs: number;
	work: () => Promise<{ value: T; charge: boolean }>;
	now?: () => number;
}): Promise<AttemptOutcome<T>> {
	const now = opts.now ?? Date.now;
	// 1. Admission: refuse, uncharged, if any bucket is already full. A keyed
	// bucket is only looked up here (no allocation) — globals come first.
	for (const b of opts.buckets) {
		const t = now();
		const c = 'key' in b ? b.limit.counterFor(b.key, t, false) : b.limit.counterFor();
		if (c?.exhausted(t)) return { kind: 'limited', retryAfterSec: c.retryAfterSec(t) };
	}
	// 2. A slot, bounded wait.
	const release = await opts.slots.acquire(opts.waitMs);
	if (!release) return { kind: 'busy' };
	const refunds: Array<() => void> = [];
	try {
		// 3. Reserve in every bucket, all or nothing.
		const t = now();
		for (const b of opts.buckets) {
			const c = 'key' in b ? b.limit.counterFor(b.key, t, true) : b.limit.counterFor();
			if (!c) continue; // keyed map full: the global bucket still applies
			if (c.exhausted(t)) {
				for (const r of refunds) r();
				return { kind: 'limited', retryAfterSec: c.retryAfterSec(t) };
			}
			refunds.push(c.take(t));
		}
		// 4. The work. 5. Refund unless it was a real failure. An exception is
		// infrastructure (a DB outage, say), never the person's fault: it
		// refunds, so recovery doesn't find everyone locked out (CODEX1 code #10).
		let charge = false;
		try {
			const r = await opts.work();
			charge = r.charge;
			return { kind: 'done', value: r.value };
		} finally {
			if (!charge) for (const r of refunds) r();
		}
	} finally {
		release();
	}
}

// ── The app's limits ────────────────────────────────────────────────────────

const MIN = 60_000;

/** Four concurrent argon2 operations app-wide; a request waits up to 10 s for one. */
export const ARGON_SLOTS = new Slots(4);
export const ARGON_WAIT_MS = 10_000;

export const LOGIN_GLOBAL = new GlobalLimit({ limit: 300, windowMs: 10 * MIN });
export const LOGIN_PER_USER = new KeyedLimit({ limit: 10, windowMs: 15 * MIN });

/** Account links (/join, /invite): failed submits, per link and overall. */
export const LINK_GLOBAL = new GlobalLimit({ limit: 100, windowMs: 10 * MIN });
export const LINK_PER_TOKEN = new KeyedLimit({ limit: 10, windowMs: 10 * MIN });
/** Link state checks (?/check): cheap, but bounded overall. */
export const LINK_CHECK_GLOBAL = new GlobalLimit({ limit: 300, windowMs: 10 * MIN });

/** Change password: per account. */
export const PASSWORD_CHANGE_PER_USER = new KeyedLimit({ limit: 5, windowMs: 15 * MIN });

/** Normalised, length-bounded username key. */
export function usernameKey(username: string): string {
	return username.trim().toLowerCase().slice(0, 64);
}

/**
 * A cheap request with no expensive work behind it (an account link's
 * ?/check): one unit from a global bucket, or a refusal with Retry-After.
 */
export function admitCheap(limit: GlobalLimit, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
	const c = limit.counterFor();
	if (c.exhausted(now)) return { ok: false, retryAfterSec: c.retryAfterSec(now) };
	c.take(now);
	return { ok: true };
}
