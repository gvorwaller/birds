import { describe, expect, it } from 'vitest';
import { bodyOf, groupMessage, inviteMessage, mailtoFor, MAILTO_MAX, resetMessage } from './account-messages';

const LINK = 'https://birds.gaylon.photos/invite#t=' + 'A'.repeat(43);
const EXP = '2026-12-29T15:00:00.000Z';

describe('account messages', () => {
	it('personal invite: link first, then the checklist, then the highlights', () => {
		const m = inviteMessage({ displayName: 'Ann Lee', username: 'annlee', link: LINK, expiresAt: EXP });
		const b = bodyOf(m);
		expect(b.startsWith('Hi Ann,')).toBe(true);
		expect(b.indexOf(LINK)).toBeLessThan(b.indexOf('Get started'));
		expect(b).toContain('Your username is annlee.');
		expect(b).toContain('December 29, 2026');
		for (const f of ['Home:', 'Field guide:', 'Recent sightings', 'Forecast:', 'Trips:']) expect(b).toContain(f);
		expect(b.length).toBeLessThan(1200);
	});

	it('group link: forwardable as is, with the seats and date', () => {
		const b = bodyOf(groupMessage({ label: 'Duval Audubon', link: LINK, expiresAt: EXP, seats: 25 }));
		expect(b).toContain('first 25 people');
		expect(b).toContain('Gaylon Vorwaller built');
		expect(b).toContain('Delete this line before forwarding.');
		expect(b).not.toMatch(/member/i);
	});

	it('reset: the username, the link, and "ignore if you didn’t ask"', () => {
		const b = bodyOf(resetMessage({ username: 'annlee', link: LINK, expiresAt: EXP }));
		expect(b).toContain('(annlee)');
		expect(b).toContain(LINK);
		expect(b).toContain('ignore it');
	});

	it('mailto: every field encoded, nothing breaks the URI', () => {
		const m = inviteMessage({ displayName: 'José & Ana #1', username: 'jose', link: LINK, expiresAt: EXP });
		const uri = mailtoFor(m, 'jose+birds@example.org')!;
		expect(uri.startsWith('mailto:jose%2Bbirds%40example.org?subject=')).toBe(true);
		const q = new URL(uri);
		expect(decodeURIComponent(q.searchParams.get('body') ?? '')).toBeTruthy();
		// The ampersand and hash in the name are encoded, so the body survives whole.
		expect(uri.split('&').length).toBe(2);
		expect(uri).not.toContain('#');
		expect(decodeURIComponent(uri.split('&body=')[1])).toContain('Hi José,');
	});

	it('a reset leaves To: empty', () => {
		expect(mailtoFor(resetMessage({ username: 'a', link: LINK, expiresAt: EXP }), null)?.startsWith('mailto:?subject=')).toBe(true);
	});

	it('stays within the mailto cap, shortening the highlights before anything else', () => {
		for (const m of [
			inviteMessage({ displayName: 'Ann', username: 'ann', link: LINK, expiresAt: EXP }),
			groupMessage({ label: 'Duval Audubon', link: LINK, expiresAt: EXP, seats: 25 })
		])
			expect(mailtoFor(m, 'ann@example.org')!.length).toBeLessThanOrEqual(MAILTO_MAX);
		const long = inviteMessage({ displayName: 'Å'.repeat(300), username: 'x', link: LINK, expiresAt: EXP });
		const uri = mailtoFor(long, 'a@b.co')!;
		expect(uri.length).toBeLessThanOrEqual(MAILTO_MAX);
		expect(decodeURIComponent(uri)).toContain(LINK);
	});

	it('a name cut at 40 characters never splits an emoji (CODEX1 code #13)', () => {
		// 39 letters, then an emoji: a UTF-16 cut at 40 would leave half of it.
		const name = `${'a'.repeat(39)}🐦🐦`;
		const m = inviteMessage({ displayName: name, username: 'x', link: LINK, expiresAt: EXP });
		expect(m.paragraphs[0]).toBe(`Hi ${'a'.repeat(39)}🐦,`);
		expect(() => mailtoFor(m, 'a@b.co')).not.toThrow();
		// Half an emoji typed straight in is made safe too.
		const lone = inviteMessage({ displayName: 'Ann\uD83D', username: 'x', link: LINK, expiresAt: EXP });
		expect(() => mailtoFor(lone, null)).not.toThrow();
	});

	it('too long even at its shortest: no mailto, so the dialog offers Copy only', () => {
		const m = inviteMessage({ displayName: 'Ann', username: 'x', link: LINK, expiresAt: EXP });
		const hugeTo = `${'é'.repeat(240)}@example.org`;
		expect(mailtoFor(m, hugeTo)).toBeNull();
	});
});
