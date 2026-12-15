<script lang="ts">
	// td-4acf1a: Get started — eBird API key, life list, home area, then a few
	// things to try. Done steps fold away; Skip is always there.
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { jobsPoll } from '$lib/job-poll.svelte';
	import { EBIRD_FORGOT_PASSWORD_URL, EBIRD_FORGOT_USERNAME_URL } from '$lib/ebird-links';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let busy = $state('');
	let announce = $state('');

	const keyDone = $derived(data.hasKey);
	const lifeDone = $derived(data.lifeCount > 0);
	const homeDone = $derived(data.homeSet);
	const syncing = $derived(data.syncJobId != null);

	// While a sync runs, look again every few seconds; the count appears when it lands.
	$effect(() => {
		if (!syncing) return;
		jobsPoll.track(data.syncJobId!);
		const t = setInterval(() => void invalidateAll(), 4000);
		return () => clearInterval(t);
	});

	function stepAction(step: number, name: string): SubmitFunction {
		return () => {
			busy = name;
			return async ({ result, update }) => {
				await update({ reset: result.type === 'success' });
				busy = '';
				if (result.type === 'success') {
					const done = step === 1 ? data.hasKey : step === 2 ? data.lifeCount > 0 || data.syncJobId != null : false;
					if (done) {
						announce = step === 2 && data.lifeCount === 0 ? 'Life list sync started.' : `Step ${step} done.`;
						await tick();
						document.getElementById(`step-${step + 1}`)?.focus();
					}
				}
			};
		};
	}
	const msgFor = (step: number) => (form && 'step' in form && form.step === step ? form : null);
</script>

<svelte:head>
	<title>Get started — birds</title>
</svelte:head>

<div class="page">
	<header class="page-head">
		<h1>Get started</h1>
		<p class="sub">Hi {data.displayName}. Three steps, about five minutes.</p>
		<a class="skip" href="/">Skip for now: go to Home</a>
	</header>
	<p class="live" aria-live="polite">{announce}</p>

	<!-- Step 1 -->
	<section class="card step" class:done={keyDone}>
		<h2 id="step-1" tabindex="-1">1. eBird API key {#if keyDone}<span class="tick">✓ Done</span>{/if}</h2>
		<details open={!keyDone}>
			<summary>{keyDone ? 'Replace your key' : 'How to get one'}</summary>
			<p>The key lets Birds show recent eBird sightings and rarities near you. It's free.</p>
			<ol>
				<li>
					Open <a href="https://ebird.org/api/keygen" target="_blank" rel="noopener">ebird.org/api/keygen</a> (new tab)
					and sign in with your eBird account.
				</li>
				<li>
					eBird asks for a project title and description. Type anything short, such as “Personal birding
					planner”. It's approved at once.
				</li>
				<li>Copy the key and paste it below.</li>
			</ol>
			<form method="POST" action="?/save_key#step-1" use:enhance={stepAction(1, 'key')}>
				<input type="hidden" name="accountId" value={data.accountId} />
				<label>
					<span>Your eBird API key</span>
					<input type="text" name="api_key" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required />
				</label>
				<button type="submit" disabled={busy === 'key'}>{busy === 'key' ? 'Saving…' : 'Save key'}</button>
			</form>
		</details>
		{#if msgFor(1)}<p class={msgFor(1)?.error ? 'err' : 'ok'} role={msgFor(1)?.error ? 'alert' : 'status'}>{msgFor(1)?.error ?? msgFor(1)?.message}</p>{/if}
	</section>

	<!-- Step 2 -->
	<section class="card step" class:done={lifeDone}>
		<h2 id="step-2" tabindex="-1">
			2. Your life list {#if lifeDone}<span class="tick">✓ {data.lifeCount.toLocaleString()} species</span>{/if}
		</h2>
		<!-- A failed sync reads as an error, not a note (AGY4 #10). -->
		<p class="status" class:err={!syncing && !!data.syncError} aria-live="polite">
			{#if syncing}Syncing your life list… you can carry on to step 3.{:else if data.syncError}The last sync didn't work: {data.syncError}{#if lifeDone} The list shown is from before it.{/if}{:else if data.syncPartial}Your life list is in, but it's incomplete: {data.syncPartial}{/if}
		</p>
		{#if !lifeDone}
			<p class="note">Until your life list is in, every bird shows as one you need.</p>
		{/if}
		<!-- td-bc09b9: stays open after eBird refuses a sign-in, so the form,
		     what was typed and the Forgot links are still there to fix it. -->
		<details open={(!lifeDone && !syncing) || !!msgFor(2)?.error}>
			<summary>{lifeDone ? 'Bring it in again' : 'Two ways to bring it in'}</summary>
			<!-- Two native disclosures (one open at a time where the browser
			     supports name=; both usable where it doesn't, and with no JS):
			     CODEX1 code #12. -->
			<details class="way" name="life-way" open>
				<summary>With your eBird sign-in</summary>
				<p>
					Birds signs in to eBird as you to read your life list, and keeps it current. Your sign-in is stored
					encrypted. This kind of sync can stop working when eBird changes its site; the CSV upload always works.
				</p>
				<form method="POST" action="?/save_login#step-2" use:enhance={stepAction(2, 'login')}>
					<input type="hidden" name="accountId" value={data.accountId} />
					<label><span>eBird username</span><input type="text" name="ebird_username" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required /></label>
					<label><span>eBird password</span><input type="password" name="ebird_password" autocomplete="off" required /></label>
					<p class="note">
						Use the username you sign in to ebird.org with, not your email address. Birds checks them with eBird
						before saving. Forgot your <a href={EBIRD_FORGOT_USERNAME_URL} target="_blank" rel="noopener">eBird username</a>
						or <a href={EBIRD_FORGOT_PASSWORD_URL} target="_blank" rel="noopener">password</a>?
					</p>
					<button type="submit" disabled={busy === 'login'}>{busy === 'login' ? 'Checking with eBird…' : 'Save and sync my life list'}</button>
				</form>
				{#if data.loginSet && !syncing && data.syncError}
					<form method="POST" action="?/sync_again#step-2" use:enhance={stepAction(2, 'again')}>
						<input type="hidden" name="accountId" value={data.accountId} />
						<button type="submit" class="secondary" disabled={busy === 'again'}>Try the sync again</button>
					</form>
				{/if}
			</details>
			<details class="way" name="life-way">
				<summary>Upload a CSV from eBird</summary>
				<ol>
					<li>
						On eBird, open <a href="https://ebird.org/lifelist" target="_blank" rel="noopener">My eBird → Life List</a>
						and use <strong>Download (CSV)</strong>.
					</li>
					<li>Upload that file here.</li>
				</ol>
				<p class="note">
					“Download my data” is different: eBird emails a .zip. Unzip it first and upload MyEBirdData.csv from
					inside it.
				</p>
				<form method="POST" action="?/import_csv#step-2" enctype="multipart/form-data" use:enhance={stepAction(2, 'csv')}>
					<input type="hidden" name="accountId" value={data.accountId} />
					<label><span>eBird CSV file</span><input type="file" name="csv" accept=".csv,text/csv" required /></label>
					<button type="submit" disabled={busy === 'csv'}>{busy === 'csv' ? 'Importing…' : 'Import my life list'}</button>
				</form>
			</details>
		</details>
		{#if msgFor(2)}<p class={msgFor(2)?.error ? 'err' : 'ok'} role={msgFor(2)?.error ? 'alert' : 'status'}>{msgFor(2)?.error ?? msgFor(2)?.message}</p>{/if}
	</section>

	<!-- Step 3 -->
	<section class="card step" class:done={homeDone}>
		<h2 id="step-3" tabindex="-1">3. Home area {#if homeDone}<span class="tick">✓ Done</span>{/if}</h2>
		{#if homeDone}
			<p>Saved{data.homeLabel ? `: ${data.homeLabel}` : ''}. Home shows what's being reported around it.</p>
		{:else}
			<p>Pick the area you bird most. Home shows what's being reported around it, with the birds you still need.</p>
		{/if}
		<a class="button-link" href="/settings?returnTo=%2Fwelcome#home-location">{homeDone ? 'Change it in Settings' : 'Set your home area in Settings'}</a>
	</section>

	<!-- Step 4 -->
	<section class="card step">
		<h2 id="step-4" tabindex="-1">Things to try</h2>
		<ul class="try">
			<li><a href="/">Home</a> — what's being reported near you now, with the birds you still need picked out.</li>
			<li><a href="/species">Field guide</a> — every species in the world, with similar species side by side. Try <a href="/species/amecro">American Crow</a>.</li>
			<li><a href="/forecast/data">Hotspots &amp; data</a> — recent sightings for any hotspot.</li>
			<li><a href="/forecast">Forecast</a> — where and when a species turns up, by month.</li>
			<li><a href="/trips">Trips</a> — a few stops planned around the birds you need.</li>
		</ul>
		<p class="note">Help → Getting started has these steps too.</p>
	</section>

	<a class="skip" href="/">Skip for now: go to Home</a>
</div>

<style>
	.page {
		max-width: 760px;
		margin: 0 auto;
		padding: 16px;
	}
	.page-head {
		margin: 4px 0 12px;
	}
	h1 {
		font-size: 1.4rem;
	}
	.sub {
		color: var(--muted);
		font-size: 0.89rem;
		margin-top: 4px;
	}
	.skip {
		display: inline-flex;
		align-items: center;
		min-height: 48px;
		color: var(--link);
		font-weight: 600;
	}
	.live {
		margin: 0;
		color: var(--accent);
	}
	.card {
		background: var(--card);
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 16px;
		margin-bottom: 12px;
	}
	h2 {
		font-size: 1.05rem;
		margin-bottom: 8px;
	}
	h2:focus {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.tick {
		color: var(--seen-text);
		font-size: 0.9rem;
		margin-left: 6px;
	}
	details summary {
		min-height: 48px;
		display: flex;
		align-items: center;
		cursor: pointer;
		color: var(--link);
		font-weight: 600;
	}
	ol,
	ul.try {
		margin: 8px 0 12px;
		padding-left: 1.3rem;
	}
	li + li {
		margin-top: 6px;
	}
	p {
		margin: 0 0 10px;
	}
	.note,
	.status {
		color: var(--muted);
		font-size: 0.9rem;
	}
	.status:empty {
		display: none;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 420px;
		margin-bottom: 8px;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	label span {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--muted);
	}
	input[type='text'],
	input[type='password'],
	input[type='file'] {
		min-height: 48px;
		padding: 8px 10px;
		font-size: 1rem;
		background: var(--bg);
		color: var(--text);
		border: 1px solid var(--border);
		border-radius: 8px;
	}
	details.way {
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0 12px;
		margin-bottom: 8px;
	}
	details.way[open] {
		padding-bottom: 8px;
	}
	button,
	.button-link {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 48px;
		padding: 10px 18px;
		border-radius: 8px;
		border: 1px solid var(--accent);
		background: var(--accent);
		color: var(--on-accent);
		font-weight: 600;
		text-decoration: none;
		align-self: flex-start;
	}
	button.secondary {
		background: var(--card);
		color: var(--text);
		border-color: var(--border);
	}
	button:disabled {
		opacity: 0.5;
	}
	.ok {
		color: var(--seen-text);
		font-weight: 600;
	}
	.err {
		color: var(--danger);
		font-weight: 600;
	}
</style>
