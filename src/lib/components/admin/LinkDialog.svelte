<!--
  td-4acf1a: the one-time account link, shown to the admin once (a personal
  invite, a reset, or a group link). A native modal <dialog>: the page behind
  is inert and focus stays inside. It closes ONLY on Done — not on Escape or a
  backdrop tap — so a stray tap on a phone can't lose a link that's never
  shown again (AGY4 #10, GROK2 #6). Focus goes back to the button that
  opened it (WebKit doesn't do that by itself).
-->
<script lang="ts" module>
	export type LinkDialogData =
		| { kind: 'invite' | 'reset'; link: string; expiresAt: string; username: string; displayName: string; email: string | null }
		| { kind: 'group'; link: string; expiresAt: string; label: string; seats: number };
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import { bodyOf, groupMessage, inviteMessage, mailtoFor, resetMessage } from '$lib/account-messages';

	let { value, opener = null, onclose }: { value: LinkDialogData | null; opener?: HTMLElement | null; onclose: () => void } = $props();

	let dialog = $state<HTMLDialogElement | null>(null);
	let heading = $state<HTMLHeadingElement | null>(null);
	let copied = $state('');

	const message = $derived(
		!value
			? null
			: value.kind === 'group'
				? groupMessage({ label: value.label, link: value.link, expiresAt: value.expiresAt, seats: value.seats })
				: value.kind === 'invite'
					? inviteMessage({ displayName: value.displayName, username: value.username, link: value.link, expiresAt: value.expiresAt })
					: resetMessage({ username: value.username, link: value.link, expiresAt: value.expiresAt })
	);
	// A reset leaves To: empty: Gaylon sends it to a contact he knows is theirs.
	const to = $derived(value && value.kind === 'invite' ? value.email : null);
	// null when even the shortest message is too long for a mailto (CODEX1 code #13).
	const mailto = $derived(message ? mailtoFor(message, to) : null);
	const title = $derived(
		!value
			? ''
			: value.kind === 'group'
				? `Group link for ${value.label}`
				: value.kind === 'invite'
					? `Invite link for ${value.displayName}`
					: `Reset link for ${value.displayName}`
	);
	const expires = $derived(
		value ? new Date(value.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
	);

	$effect(() => {
		if (value && dialog && !dialog.open) {
			copied = '';
			showBody = false;
			dialog.showModal();
			void tick().then(() => heading?.focus());
		}
	});

	// The message as selectable text, shown only when the clipboard refuses
	// (CODEX1 re-review #13): the link has its own field, the message didn't.
	let showBody = $state(false);
	let bodyField = $state<HTMLTextAreaElement | null>(null);

	async function copy(text: string, what: string, field?: HTMLElement | null) {
		try {
			await navigator.clipboard.writeText(text);
			copied = `${what} copied.`;
		} catch {
			// No clipboard permission: select it so the person can copy by hand.
			if (what === 'Message') {
				showBody = true;
				await tick();
				field = bodyField;
			}
			if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
				field.focus();
				field.select();
			}
			copied = `Select and copy the ${what.toLowerCase()} by hand.`;
		}
	}

	// Focus goes back in the same tick as close(): the close event fires later,
	// and until then focus would sit on a Done button that's no longer shown.
	function returnFocus() {
		if (opener?.isConnected && !(opener as HTMLButtonElement).disabled) opener.focus();
	}
	function done() {
		dialog?.close();
		returnFocus();
	}
	function onDialogClose() {
		onclose();
		if (!document.activeElement || document.activeElement === document.body) returnFocus();
	}

	let linkField = $state<HTMLInputElement | null>(null);
</script>

<dialog
	bind:this={dialog}
	class="link-dialog"
	aria-labelledby="link-dialog-title"
	oncancel={(e) => e.preventDefault()}
	onclose={onDialogClose}
>
	{#if value && message}
		<h3 id="link-dialog-title" tabindex="-1" bind:this={heading}>{title}</h3>
		{#if value.kind === 'group'}
			<p>
				Anyone with this link can make their own account, until {expires}, for the first {value.seats} people.
				<strong>Shown only once.</strong> Copy or email it now. If it's lost, cancel this link and create a new one.
			</p>
		{:else}
			<p>
				It works once and expires {expires}. Their username is <strong>{value.username}</strong>.
				<strong>Shown only now.</strong> If it's lost, use Replace {value.kind === 'invite' ? 'invite' : 'reset'} link on their row.
			</p>
		{/if}

		<label class="link-field">
			<span>Link</span>
			<input type="text" readonly value={value.link} bind:this={linkField} onfocus={(e) => e.currentTarget.select()} />
		</label>

		{#if value.kind === 'reset'}
			<p class="note">
				Send this only to an email or phone number you already know is theirs. Anyone with the link can set the
				password.
			</p>
			{#if value.email}
				<p class="stored">
					Stored address (unverified): <span class="addr">{value.email}</span>
					<button type="button" class="btn small" onclick={() => copy(value.email ?? '', 'Address')}>Copy address</button>
				</p>
			{/if}
		{:else if value.kind === 'group'}
			<p class="note">Add the recipient's address in Mail before sending.</p>
		{/if}

		<div class="actions">
			{#if mailto}
				<a class="btn primary" href={mailto}>{value.kind === 'group' ? 'Email this message' : value.kind === 'invite' ? 'Email invite' : 'Email reset link'}</a>
			{/if}
			<button type="button" class="btn" onclick={() => copy(bodyOf(message), 'Message')}>Copy message</button>
			<button type="button" class="btn" onclick={() => copy(value.link, 'Link', linkField)}>Copy link</button>
			<button type="button" class="btn" onclick={done}>Done</button>
		</div>
		<p class="hint">{mailto ? "If Mail doesn't open, use Copy message." : 'This message is too long to open in Mail. Use Copy message, then paste it into a new email.'}</p>
		{#if showBody}
			<label class="link-field">
				<span>Message</span>
				<textarea readonly rows="8" bind:this={bodyField}>{bodyOf(message)}</textarea>
			</label>
		{/if}
		<p class="copied" aria-live="polite">{copied}</p>
	{/if}
</dialog>

<style>
	.link-dialog {
		background: var(--card);
		color: var(--text);
		border: 1px solid var(--border);
		border-radius: 12px;
		width: min(520px, calc(100% - 32px));
		max-height: calc(100dvh - 32px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
		overflow-y: auto;
		padding: 20px;
		/* The global reset zeroes margins; a modal centres itself with auto (AGY4 #2). */
		margin: auto;
	}
	.link-dialog::backdrop {
		background: rgb(0 0 0 / 65%);
	}
	h3 {
		font-size: 1.1rem;
		margin: 0 0 8px;
	}
	h3:focus {
		outline: none;
	}
	p {
		margin: 0 0 12px;
		font-size: 0.92rem;
	}
	.link-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-bottom: 12px;
	}
	.link-field span {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--muted);
	}
	.link-field input,
	.link-field textarea {
		min-height: 48px;
		font-size: 1rem;
		padding: 8px 10px;
		background: var(--bg);
		color: var(--text);
		border: 1px solid var(--border);
		border-radius: 8px;
		overflow-wrap: anywhere;
	}
	.note,
	.stored {
		color: var(--text);
	}
	.addr {
		user-select: all;
		overflow-wrap: anywhere;
		font-weight: 600;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin: 4px 0 8px;
	}
	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 48px;
		padding: 0 14px;
		border-radius: 8px;
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--text);
		font-size: 0.95rem;
		font-weight: 600;
		text-decoration: none;
		cursor: pointer;
	}
	.btn.primary {
		background: var(--accent);
		color: var(--on-accent);
		border-color: var(--accent);
	}
	.btn.small {
		min-height: 48px;
	}
	.stored {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}
	.hint,
	.copied {
		color: var(--muted);
		font-size: 0.85rem;
		margin: 0;
	}
	.copied {
		min-height: 1.2em;
		color: var(--accent);
		margin-top: 6px;
	}
	@media (max-width: 640px) {
		.actions {
			flex-direction: column;
		}
		.actions .btn {
			width: 100%;
		}
	}
</style>
