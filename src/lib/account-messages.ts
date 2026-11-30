/**
 * The messages Gaylon sends with an account link (td-4acf1a): a personal
 * invite, a group link (written for the chapter president to forward as is),
 * and a password reset. Pure; the admin dialog turns each into a `mailto:`
 * link and a "Copy message" text.
 *
 * Every mailto field is encoded on its own, and the whole encoded URI is kept
 * to MAILTO_MAX characters so it opens in Mail on Mac and iPhone. The
 * templates are about 1,100 characters raw; only an unusually long name or
 * label makes `mailtoFor` shorten the "Things to try" list.
 */

export const MAILTO_MAX = 2000;

export interface Message {
	subject: string;
	/** Paragraphs; the body is these joined by a blank line. */
	paragraphs: string[];
	/** The paragraph index of "Things to try", the first thing to shorten. */
	tryIndex: number | null;
}

const fmtDate = (iso: string) =>
	new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

const GET_STARTED =
	'Then follow the Get started checklist in the app. It walks you through a free eBird API key, your life list and your home area — about five minutes. Help → Getting started has the same steps.';

const THINGS_TO_TRY = [
	'Things to try:',
	'• Home: what’s being reported near you now, with the birds you still need picked out',
	'• Field guide: every species in the world, with similar species compared side by side',
	'• Recent sightings for any hotspot',
	'• Forecast: where and when a species turns up, by month',
	'• Trips: a few stops planned around the birds you need'
].join('\n');

const THINGS_TO_TRY_SHORT =
	'Things to try: Home (birds you still need, reported near you), the Field guide (every species, with look-alikes), and Trips.';

export function inviteMessage(m: { displayName: string; username: string; link: string; expiresAt: string }): Message {
	// The greeting's name is capped, so a long display name can't push the
	// encoded mailto past its limit.
	const first = capChars(wellFormed(m.displayName.trim().split(/\s+/)[0] || 'there'), 40);
	return {
		subject: 'Your Birds account',
		paragraphs: [
			`Hi ${first},`,
			'I’ve set up a Birds account for you. Birds is a free birding planner I built around your eBird life list.',
			`Tap this link to set your password. It works once and expires ${fmtDate(m.expiresAt)}. Your username is ${m.username}.\n${m.link}`,
			GET_STARTED,
			THINGS_TO_TRY,
			'Gaylon'
		],
		tryIndex: 4
	};
}

export function groupMessage(m: { label: string; link: string; expiresAt: string; seats: number }): Message {
	return {
		subject: 'Birds: a birding planner for your eBird life list',
		paragraphs: [
			'Hi — here’s the Birds link to pass along. Delete this line before forwarding.',
			'Birds is a free, personal birding planner that Gaylon Vorwaller built around your eBird life list.',
			`Tap this link to make your own account (choose your own username and password). It’s open until ${fmtDate(m.expiresAt)} for the first ${m.seats} people.\n${m.link}`,
			GET_STARTED,
			THINGS_TO_TRY
		],
		tryIndex: 4
	};
}

export function resetMessage(m: { username: string; link: string; expiresAt: string }): Message {
	return {
		subject: 'Set a new Birds password',
		paragraphs: [
			`Here’s a link to set a new password for your Birds account (${m.username}). It works once and expires ${fmtDate(m.expiresAt)}.\n${m.link}`,
			'If you didn’t ask for this, you can ignore it.'
		],
		tryIndex: null
	};
}

export function bodyOf(m: Message): string {
	return m.paragraphs.join('\n\n');
}

/**
 * The `mailto:` URI for a message, each field encoded on its own, at most
 * MAILTO_MAX characters: the "Things to try" list is shortened, then dropped,
 * before anything else. `to` may be empty (a reset: Gaylon picks the
 * recipient himself).
 */
export function mailtoFor(m: Message, to: string | null): string | null {
	const enc = (v: string) => encodeURIComponent(wellFormed(v));
	const build = (msg: Message) => `mailto:${to ? enc(to) : ''}?subject=${enc(msg.subject)}&body=${enc(bodyOf(msg))}`;
	const fits = (uri: string) => (uri.length <= MAILTO_MAX ? uri : null);
	const whole = fits(build(m));
	if (whole || m.tryIndex === null) return whole;
	const shorter = fits(build({ ...m, paragraphs: m.paragraphs.map((p, i) => (i === m.tryIndex ? THINGS_TO_TRY_SHORT : p)) }));
	if (shorter) return shorter;
	// Still too long (a very long address, say): no mailto at all. The dialog
	// then offers Copy message and Copy link only (CODEX1 code #13).
	return fits(build({ ...m, paragraphs: m.paragraphs.filter((_, i) => i !== m.tryIndex) }));
}

/**
 * Lone UTF-16 surrogates (half an emoji) become U+FFFD, so
 * encodeURIComponent can never throw on text a person typed.
 */
export function wellFormed(v: string): string {
	return v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

/** The first `n` characters by code point, never splitting a surrogate pair. */
function capChars(v: string, n: number): string {
	return Array.from(v).slice(0, n).join('');
}
