<!--
  td-4acf1a: Settings → User admin → Group links. One link per group (e.g.
  "Duval Audubon") lets up to N people make their own account until a date.
  Creating one shows it once in the link dialog (the page's LinkDialog).
  Cancelling asks first, in its own small dialog: Escape or Keep link leaves
  the link alone.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import type { LinkDialogData } from './LinkDialog.svelte';

	type Row = {
		id: number;
		label: string;
		maxUses: number;
		usedCount: number;
		expiresAt: string;
		revokedAt: string | null;
		createdByName: string | null;
		open: boolean;
	};
	let { links, onlink }: { links: Row[]; onlink: (d: LinkDialogData, opener: HTMLElement | null) => void } = $props();

	const open = $derived(links.filter((l) => l.open));
	const past = $derived(links.filter((l) => !l.open));
	const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
	function pastState(l: Row): string {
		if (l.revokedAt) return `cancelled ${day(l.revokedAt)}`;
		if (l.usedCount >= l.maxUses) return 'full';
		return `expired ${day(l.expiresAt)}`;
	}

	let creating = $state(false);
	let createError = $state('');
	const create: SubmitFunction = ({ submitter }) => {
		creating = true;
		createError = '';
		return async ({ result, update }) => {
			creating = false;
			if (result.type === 'success' && result.data?.linkDialog) {
				onlink(result.data.linkDialog as LinkDialogData, submitter as HTMLElement | null);
				await update();
			} else if (result.type === 'failure') {
				createError = String(result.data?.error ?? 'That didn’t work.');
			} else await update();
		};
	};

	// Cancel confirmation: one native disclosure per row ("Cancel link…" opens
	// the warning and the real button), the same with or without JavaScript
	// and through hydration, so an open or focused confirmation is never
	// swapped out from under the admin (CODEX1 code review #12, round 3). With
	// JavaScript the post is enhanced: announced, and focus goes to the heading
	// because the cancelled row disappears.
	let heading = $state<HTMLHeadingElement | null>(null);
	let cancelledNote = $state('');
	let cancelling = $state<number | null>(null);
	function doCancel(row: Row): SubmitFunction {
		return () => {
			cancelling = row.id;
			cancelledNote = '';
			return async ({ result, update }) => {
				cancelling = null;
				if (result.type === 'success') cancelledNote = `${row.label} link cancelled.`;
				await update();
				if (result.type === 'success') {
					await tick();
					heading?.focus();
				}
			};
		};
	}
</script>

<section class="card" aria-labelledby="group-links-title">
	<h2 id="group-links-title" tabindex="-1" bind:this={heading}>Group links</h2>
	<p class="sub2">
		One link for a group, such as a bird club: anyone who has it can make their own account, until the date
		you choose, for as many people as you allow. You get a notification when someone joins.
	</p>
	<p class="live" aria-live="polite">{cancelledNote}</p>

	{#each open as l (l.id)}
		<div class="row">
			<div class="grow">
				<div class="name">{l.label}</div>
				<div class="meta">{l.usedCount} of {l.maxUses} joined · open until {day(l.expiresAt)}</div>
			</div>
			<details class="cancel-confirm">
				<!-- Open, the same button reads "Keep the link": tapping it again closes
				     the warning and changes nothing (AGY4 #4). -->
				<summary class="btn"><span class="when-closed">Cancel link…</span><span class="when-open">Keep the link</span></summary>
				<div class="cancel-panel">
					<p>Nobody else can join with it. People who already joined keep their accounts.</p>
					<form method="POST" action="?tab=users&/cancel_group_link" use:enhance={doCancel(l)}>
						<input type="hidden" name="link_id" value={l.id} />
						<input type="hidden" name="label" value={l.label} />
						<button type="submit" class="btn danger" disabled={cancelling === l.id}>
							{cancelling === l.id ? 'Cancelling…' : `Cancel the ${l.label} link`}
						</button>
					</form>
				</div>
			</details>
		</div>
	{:else}
		<p class="muted">No group link is open.</p>
	{/each}

	<details class="add-user">
		<summary>New group link…</summary>
		<form method="POST" action="?tab=users&/create_group_link" use:enhance={create} class="create-form">
			<label>
				<span>Group name</span>
				<input type="text" name="label" maxlength="60" placeholder="Duval Audubon" required />
			</label>
			<label>
				<span>How many people</span>
				<input type="text" name="seats" inputmode="numeric" pattern="[0-9]*" value="25" required />
			</label>
			<label>
				<span>Days open</span>
				<input type="text" name="days" inputmode="numeric" pattern="[0-9]*" value="30" required />
			</label>
			{#if createError}<p class="err" role="alert">{createError}</p>{/if}
			<button type="submit" class="btn primary" disabled={creating}>{creating ? 'Creating…' : 'Create link'}</button>
		</form>
	</details>

	{#if past.length > 0}
		<details class="add-user">
			<summary>Past group links ({past.length})</summary>
			{#each past as l (l.id)}
				<div class="row">
					<div class="grow">
						<div class="name">{l.label}</div>
						<div class="meta">{l.usedCount} of {l.maxUses} joined · {pastState(l)}</div>
					</div>
				</div>
			{/each}
		</details>
	{/if}
</section>


<style>
	.cancel-confirm {
		max-width: 100%;
	}
	.cancel-confirm summary {
		list-style: none;
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.cancel-confirm[open] .when-closed,
	.cancel-confirm:not([open]) .when-open {
		display: none;
	}
	.cancel-confirm summary::-webkit-details-marker {
		display: none;
	}
	.cancel-panel {
		margin-top: 8px;
		max-width: 360px;
		padding: 12px;
		border: 1px solid var(--danger);
		border-radius: 8px;
		background: var(--bg);
	}
	.cancel-panel p {
		margin: 0 0 8px;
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
		margin-bottom: 6px;
	}
	/* Focus lands here after a cancel; keep it visible, as on Get started
	   (CODEX1 round 4). */
	h2:focus {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.sub2,
	.muted,
	.meta {
		color: var(--muted);
		font-size: 0.88rem;
	}
	.live {
		margin: 0;
		min-height: 0;
		color: var(--accent);
		font-size: 0.9rem;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
		border-top: 1px solid var(--border);
	}
	.grow {
		flex: 1;
		min-width: 0;
	}
	.name {
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.add-user {
		margin-top: 12px;
	}
	.add-user summary {
		min-height: 48px;
		display: flex;
		align-items: center;
		cursor: pointer;
		font-weight: 600;
		color: var(--link);
	}
	.create-form {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 360px;
	}
	.create-form label {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.create-form label span {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--muted);
	}
	.create-form input {
		min-height: 48px;
		font-size: 1rem;
		padding: 8px 10px;
		background: var(--bg);
		color: var(--text);
		border: 1px solid var(--border);
		border-radius: 8px;
	}
	.err {
		color: var(--danger);
		font-size: 0.9rem;
		margin: 0;
	}
	.btn {
		min-height: 48px;
		padding: 0 14px;
		border-radius: 8px;
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--text);
		font-size: 0.95rem;
		font-weight: 600;
		cursor: pointer;
	}
	.btn.primary {
		background: var(--accent);
		color: var(--on-accent);
		border-color: var(--accent);
	}
	.btn.danger {
		background: var(--danger);
		color: var(--on-danger);
		border-color: var(--danger);
	}
	@media (max-width: 640px) {
		.row {
			flex-direction: column;
			align-items: stretch;
		}
		.row .btn,
		.cancel-panel {
			width: 100%;
			max-width: none;
		}
	}
</style>
