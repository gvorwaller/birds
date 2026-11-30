<!--
  td-4acf1a: the frame and every non-form screen of /join and /invite. Each
  result has its own screen (GROK2 #2): a check that couldn't run keeps the
  link and offers Try again; a lost link (refresh) says to reopen the message;
  a used personal link leads with Sign in; the rest say to ask Gaylon.
  Links open in a new tab: leaving this page would lose the in-memory link.
-->
<script lang="ts" module>
	export type LinkView =
		| { v: 'checking' }
		| { v: 'lost' }
		| { v: 'check_failed' }
		| { v: 'signed_in'; name: string }
		| { v: 'bad'; state: 'expired' | 'used' | 'cancelled' | 'invalid' | 'full'; label?: string; expiresAt?: string; seats?: number }
		| { v: 'ok' };
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { browser } from '$app/environment';
	import { fmtDay } from '$lib/account-link-client';

	let {
		view,
		kind,
		title,
		onretry,
		onsignout,
		signingOut = false,
		children
	}: {
		view: LinkView;
		kind: 'join' | 'invite';
		title: string;
		onretry: () => void;
		onsignout: () => void;
		signingOut?: boolean;
		children: Snippet;
	} = $props();

	const askGaylon = 'Ask Gaylon for a new link.';
</script>

<svelte:head>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="link-page">
	<div class="card">
		<p class="brand">🪶 birds</p>
		<h1>{title}</h1>

		<noscript>
			<p class="msg" role="alert">
				This page needs JavaScript to keep your link private. Turn it on, then open the link again from the
				original message.
			</p>
		</noscript>

		{#if view.v === 'checking'}
			<!-- Browser only: without JavaScript the noscript line above is all there is. -->
			{#if browser}<p class="muted" role="status">Checking your link…</p>{/if}
		{:else if view.v === 'lost'}
			<p class="msg">
				This page lost its link, for example after a refresh. Go back to the original message and tap the link
				again.
			</p>
		{:else if view.v === 'check_failed'}
			<p class="msg" role="alert">Couldn't check this link. Try again.</p>
			<button type="button" onclick={onretry}>Try again</button>
		{:else if view.v === 'signed_in'}
			<p class="msg">
				You're signed in as <strong>{view.name}</strong>. Sign out to use this link. Stay on this page — leaving
				it loses the link.
			</p>
			<button type="button" onclick={onsignout} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
		{:else if view.v === 'bad'}
			{#if view.state === 'used'}
				{#if kind === 'invite'}
					<p class="msg">This link has already been used.</p>
					<a class="button" href="/login">Sign in</a>
					<p class="muted">If that wasn't you, ask Gaylon for a new link.</p>
				{:else}
					<p class="msg">This link has already been used. {askGaylon}</p>
				{/if}
			{:else if view.state === 'full'}
				<p class="msg">
					{view.label ? `The ${view.label} link is full` : 'This link is full'}{view.seats
						? ` (${view.seats} people have joined)`
						: ''}. {askGaylon}
				</p>
			{:else if view.state === 'expired'}
				<p class="msg">This link expired{view.expiresAt ? ` on ${fmtDay(view.expiresAt)}` : ''}. {askGaylon}</p>
			{:else if view.state === 'cancelled'}
				<p class="msg">This link was cancelled. {askGaylon}</p>
			{:else}
				<p class="msg">This link doesn't work. {askGaylon}</p>
			{/if}
		{:else}
			{@render children()}
		{/if}

		<a class="privacy" href="/privacy" target="_blank" rel="noopener">Privacy</a>
	</div>
</div>

<style>
	.link-page {
		max-width: 440px;
		margin: 0 auto;
		padding: 2rem 1rem 1.5rem;
	}
	.card {
		background: var(--card);
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 1.5rem 1.25rem;
	}
	.brand {
		font-weight: 700;
		margin: 0 0 0.25rem;
	}
	h1 {
		font-size: 1.3rem;
		margin: 0 0 1rem;
	}
	.msg {
		color: var(--text);
		margin: 0 0 1rem;
	}
	.muted {
		color: var(--muted);
		font-size: 0.9rem;
	}
	/* Room between a button and the line under it (AGY4 #9). */
	.button + .muted {
		margin-top: 12px;
	}
	button,
	.button {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		min-height: 48px;
		background: var(--accent);
		color: var(--on-accent);
		border: none;
		border-radius: 8px;
		font-size: 0.95rem;
		font-weight: 600;
		text-decoration: none;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
	}
	.privacy {
		display: flex;
		align-items: center;
		min-height: 48px;
		margin-top: 0.75rem;
		color: var(--accent);
		font-size: 0.9rem;
	}
</style>
