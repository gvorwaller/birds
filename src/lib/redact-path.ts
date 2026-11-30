/**
 * Credentials that travel in a URL never reach a log or a stored diagnostic
 * (td-4acf1a, plan 1f). A trip field sheet's path carries its share token
 * (`/share/trip/<token>`); an account link carries its token in the fragment
 * (`/join#t=…`), which a pathname never includes, but a fragment is cut here
 * too in case a whole URL is passed. Shared by the server (request-timing
 * log) and the browser (nav-watch, stall reports).
 *
 * The router matches the DECODED path, so an encoded spelling such as
 * `/sh%61re/trip/<token>` reaches the same route; the match here is made on
 * decoded segments too (CODEX1 code #8). A path that can't be decoded is
 * ambiguous and comes back as `/redacted` whole. The server log also uses the
 * resolved route (hooks.server.ts), which doesn't depend on spelling at all.
 */
export const REDACTED_PATH = '/redacted';

function decoded(segment: string): string | null {
	try {
		return decodeURIComponent(segment);
	} catch {
		return null;
	}
}

export function redactPath(path: string): string {
	const noFragment = path.split('#', 1)[0];
	const q = noFragment.indexOf('?');
	const pathname = q < 0 ? noFragment : noFragment.slice(0, q);
	const search = q < 0 ? '' : noFragment.slice(q);
	const parts: string[] = [];
	for (const raw of pathname.split('/')) {
		const d = decoded(raw);
		if (d === null) return REDACTED_PATH;
		// A decoded `/` (%2F) splits too: judge the path by what it could mean.
		parts.push(...d.split('/'));
	}
	const named = parts.filter((p) => p !== '');
	if (named[0] === 'share' && named[1] === 'trip' && named.length >= 3) {
		return `/share/trip/redacted${named.length > 3 ? `/${named.slice(3).join('/')}` : ''}${search}`;
	}
	return noFragment;
}
