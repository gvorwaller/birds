<script lang="ts">
	// td-4acf1a: make your own Birds account through a group link.
	import { onMount, tick } from 'svelte';
	import { applyAction, enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import AccountLinkShell, { type LinkView } from '$components/AccountLinkShell.svelte';
	import { fmtDay, formWith, onNewLinkToken, postAction, takeLinkToken } from '$lib/account-link-client';

	let token = $state<string | null>(null);
	let view = $state<LinkView>({ v: 'checking' });
	let label = $state('');
	let expiresAt = $state('');
	let seatsLeft = $state(0);
	let signingOut = $state(false);
	let submitting = $state(false);
	let error = $state('');
	let errorField = $state('');
	let username = $state('');

	// Each check (and each submit) belongs to one link; a result that comes
	// back after a newer link arrived is dropped.
	let checkGen = 0;

	async function check() {
		const gen = ++checkGen;
		if (!token) {
			view = { v: 'lost' };
			return;
		}
		view = { v: 'checking' };
		const r = await postAction('check', formWith({ token }));
		if (gen !== checkGen) return;
		if (!r || r.type !== 'success' || !r.data) {
			view = { v: 'check_failed' };
			return;
		}
		const d = r.data as { state: string; name?: string; label?: string; expiresAt?: string; seatsLeft?: number; seats?: number };
		if (d.state === 'signed_in') view = { v: 'signed_in', name: d.name ?? '' };
		else if (d.state === 'ok') {
			label = d.label ?? '';
			expiresAt = d.expiresAt ?? '';
			seatsLeft = d.seatsLeft ?? 0;
			view = { v: 'ok' };
		} else view = { v: 'bad', state: d.state as 'expired' | 'full' | 'cancelled' | 'invalid', label: d.label, expiresAt: d.expiresAt, seats: d.seats };
	}

	async function signout() {
		signingOut = true;
		const r = await postAction('signout', new FormData());
		signingOut = false;
		if (!r || r.type !== 'success') {
			view = { v: 'check_failed' };
			return;
		}
		// The signed-out page replaces the signed-in one before the form shows.
		await invalidateAll();
		await check();
	}

	onMount(() => {
		token = takeLinkToken();
		void check();
		// Back/forward cache: the session or the link may have changed meanwhile.
		const onShow = (e: PageTransitionEvent) => {
			if (e.persisted) void check();
		};
		addEventListener('pageshow', onShow);
		const offToken = onNewLinkToken(() => {
			token = takeLinkToken();
			submitting = false;
			error = '';
			errorField = '';
			username = '';
			void check();
		});
		return () => {
			removeEventListener('pageshow', onShow);
			offToken();
		};
	});

	const submit: SubmitFunction = () => {
		const gen = checkGen;
		submitting = true;
		error = '';
		errorField = '';
		return async ({ result }) => {
			// A finished account change still lands (redirect); any other answer
			// for a link that's since been replaced is dropped.
			if (result.type === 'redirect') return applyAction(result);
			if (gen !== checkGen) return;
			submitting = false;
			if (result.type === 'failure') {
				const d = (result.data ?? {}) as { error?: string; field?: string; state?: string; name?: string };
				if (d.state === 'signed_in') view = { v: 'signed_in', name: d.name ?? '' };
				else if (d.state) view = { v: 'bad', state: d.state as 'expired' | 'full' | 'cancelled' | 'invalid', label };
				else {
					error = d.error ?? 'That didn’t work. Try again.';
					errorField = d.field ?? '';
					await tick();
					document.querySelector<HTMLElement>(`[name="${errorField}"]`)?.focus();
				}
				return;
			}
			if (result.type === 'error') error = 'Something went wrong. Try again.';
		};
	};
</script>

<svelte:head>
	<title>Make your Birds account</title>
</svelte:head>

<AccountLinkShell {view} kind="join" title="Make your Birds account" onretry={check} onsignout={signout} {signingOut}>
	<p class="lead">
		{label ? `${label} · ` : ''}open until {fmtDay(expiresAt)}{seatsLeft <= 5 ? ` · ${seatsLeft} ${seatsLeft === 1 ? 'place' : 'places'} left` : ''}.
		Birds is a birding planner built around your eBird life list.
	</p>
	<form method="POST" action="?/join" use:enhance={submit} novalidate>
		<input type="hidden" name="token" value={token ?? ''} />
		<label>
			<span>Your name</span>
			<input type="text" name="display_name" autocomplete="name" maxlength="60" required aria-invalid={errorField === 'display_name'} />
		</label>
		<label>
			<span>Username</span>
			<input
				type="text"
				name="username"
				autocomplete="username"
				autocapitalize="none"
				autocorrect="off"
				spellcheck="false"
				maxlength="32"
				required
				bind:value={username}
				oninput={() => (username = username.toLowerCase())}
				aria-invalid={errorField === 'username'}
				aria-describedby="username-help"
			/>
			<small id="username-help">3–32 characters: lowercase letters, numbers or underscores (no spaces or @).</small>
		</label>
		<label>
			<span>Password</span>
			<input type="password" name="password" autocomplete="new-password" required aria-invalid={errorField === 'password'} aria-describedby="password-help" />
			<small id="password-help">At least 8 characters.</small>
		</label>
		<label>
			<span>Password again</span>
			<input type="password" name="confirm" autocomplete="new-password" required />
		</label>
		<label>
			<span>Email (optional)</span>
			<input type="email" name="email" inputmode="email" autocomplete="email" aria-invalid={errorField === 'email'} aria-describedby="email-help" />
			<small id="email-help">Only so Gaylon can recognize your account if you need help. It isn't verified, and Birds never sends email.</small>
		</label>
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<button type="submit" disabled={submitting}>{submitting ? 'Making your account…' : 'Make my account'}</button>
	</form>
</AccountLinkShell>

<style>
	.lead {
		color: var(--muted);
		font-size: 0.9rem;
		margin: -0.5rem 0 1rem;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	label span {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--muted);
	}
	small {
		color: var(--muted);
		font-size: 0.8rem;
	}
	input {
		min-height: 48px;
		padding: 0.5rem 0.75rem;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 8px;
		color: var(--text);
		font-size: 1rem;
	}
	input:focus {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
		background: var(--card);
	}
	input[aria-invalid='true'] {
		border-color: var(--danger);
	}
	.error {
		color: var(--danger);
		font-size: 0.9rem;
		margin: 0;
	}
	button {
		min-height: 48px;
		background: var(--accent);
		color: var(--on-accent);
		border: none;
		border-radius: 8px;
		font-size: 0.95rem;
		font-weight: 600;
	}
	button:disabled {
		opacity: 0.5;
	}
</style>
