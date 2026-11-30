/**
 * Browser side of the account-link pages (td-4acf1a). The inline script in
 * app.html moved the token from the URL fragment into `window.__birdsLinkToken`
 * before SvelteKit started; `takeLinkToken` hands it to the page once and
 * deletes it, so it lives only in the page component's memory.
 *
 * Every request is a same-origin fetch to a form action (so SvelteKit's origin
 * check still applies), never a native form navigation: a failed submit keeps
 * the page — and its in-memory token — alive.
 */
import { deserialize } from '$app/forms';
import type { ActionResult } from '@sveltejs/kit';

declare global {
	interface Window {
		__birdsLinkToken?: string;
	}
}

export function takeLinkToken(): string | null {
	const t = window.__birdsLinkToken ?? null;
	delete window.__birdsLinkToken;
	return t && /^[A-Za-z0-9_-]{43}$/.test(t) ? t : t ? 'invalid' : null;
}

/**
 * A second link opened in this tab on the same page arrives as a fragment
 * change, not a new document. app.html takes its token and scrubs the URL in
 * place, then fires `birds:link-token`; the page drops everything from the
 * old link and checks the new one (CODEX1 td-4acf1a re-review #7).
 */
export const LINK_TOKEN_EVENT = 'birds:link-token';
export function onNewLinkToken(handler: () => void): () => void {
	addEventListener(LINK_TOKEN_EVENT, handler);
	return () => removeEventListener(LINK_TOKEN_EVENT, handler);
}

/** POST a form action by fetch; network failure → null. */
export async function postAction(action: string, body: FormData): Promise<ActionResult | null> {
	try {
		const res = await fetch(`?/${action}`, {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		return deserialize(await res.text());
	} catch {
		return null;
	}
}

export function formWith(entries: Record<string, string>): FormData {
	const f = new FormData();
	for (const [k, v] of Object.entries(entries)) f.set(k, v);
	return f;
}

export const fmtDay = (iso: string) =>
	new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
