import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { QueueLockTimeoutError, requestCancel } from '$server/jobs';

/** Stable body for a cancel that could not lock the job row in time (td-b99b6d Rev 3.1). */
const JOB_BUSY_BODY = {
	error: 'job_busy',
	message: 'That job is finishing a step — try cancelling again in a few seconds.'
} as const;

/** A non-admin asking to cancel a job somebody else started. */
const NOT_YOURS_BODY = {
	error: 'not_yours',
	message: 'Only the person who started this job, or an admin, can cancel it.'
} as const;

/**
 * An admin may cancel any job; anyone else only the jobs they started
 * (td-4acf1a: with birders from outside the household, the old "one household
 * pool" rule, GROK #14, would let a stranger cancel the owner's loads).
 * Viewers are already blocked from every non-GET by hooks.
 *
 * The cancel UPDATE waits at most 15 s for the job row: the worker may hold it
 * inside a fenced transaction (a large region store). A row still busy then is
 * a 503 the hub shows inline — the request never hangs.
 */
export const POST: RequestHandler = async ({ params, locals }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) throw error(400, 'bad job id');
	let outcome: Awaited<ReturnType<typeof requestCancel>>;
	try {
		// The owner rule is enforced inside the cancel's own UPDATE (CODEX1 code #4).
		outcome = await requestCancel(id, locals.user!.id, { ownJobsOnly: locals.user!.role !== 'admin' });
	} catch (err) {
		if (err instanceof QueueLockTimeoutError || (err as { code?: string } | null)?.code === '55P03') {
			return json(JOB_BUSY_BODY, {
				status: 503,
				headers: { 'cache-control': 'private, no-store', 'retry-after': '5' }
			});
		}
		throw err;
	}
	if (outcome === 'not_yours') return json(NOT_YOURS_BODY, { status: 403, headers: { 'cache-control': 'private, no-store' } });
	return json({ outcome }, { headers: { 'cache-control': 'private, no-store' } });
};
