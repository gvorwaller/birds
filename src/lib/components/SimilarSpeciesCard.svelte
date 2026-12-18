<script lang="ts" module>
	// Structurally matches the shapes from $server/species-enrichment (kept
	// local to avoid importing a server-only module into client code — same
	// pattern as SpeciesMediaCard.svelte's MediaRow).
	export interface SimilarSpeciesRow {
		species_code: string;
		com_name: string;
		sci_name: string;
		misid_count: number | null;
		note: string | null;
		photo: {
			thumbnail_url: string | null;
			source_url: string;
			creator: string | null;
			license_code: string;
			license_url: string | null;
			width: number | null;
			height: number | null;
		} | null;
		seen: boolean;
		/** Recorded in the page's state; null when no state was asked for (td-84291f). */
		recorded: boolean | null;
		rare: boolean;
	}
	/** The state the page's place is in ($server/place-state PlaceState). */
	export type SimilarArea =
		| { kind: 'state'; code: string; name: string; hasData: boolean }
		| { kind: 'unknown' };
	export interface UnresolvedSimilarRow {
		inat_sci_name: string;
		inat_com_name: string | null;
		misid_count: number;
	}
	export type InatSimilarStatus = 'pending' | 'ok' | 'none' | 'no_mapping' | 'error';
</script>

<script lang="ts">
	// Similar species card (td-460b1c Phase B, plan: docs/2026-08-27-similar-
	// species-inat-plan.md). One tier: confusion pairs sourced from iNaturalist
	// observer misidentification data, resolved and selected by the worker's
	// reconcile step. Render predicate (GROK G5/G8): the card shows when there
	// are rows OR unresolved entries OR an honest data-state to explain
	// (no_mapping/error — Gaylon 2026-08-28: "I'm the primary user, and I want
	// to know"). 'none' and 'pending' stay hidden (decision 7).
	import Badge from './Badge.svelte';
	import { speciesLinkHref, type SpeciesLocationContext } from '$lib/species-context';
	import { withReturnTo } from '$lib/navigation-context';
	import { navigationAction } from '$lib/navigation-context.svelte';
	import PartTermText from './PartTermText.svelte';
	import { linkPartTerms, type DiagramId } from '$lib/bird-parts/terms';

	let {
		similar,
		unresolved,
		inatStatus,
		backDays,
		returnTo,
		context = null,
		open = $bindable(true),
		accountId = null,
		currentSpeciesName = null,
		partsDiagram = null,
		area = null,
		scope = 'near',
		originLabel = null,
		nearHref = '#similar-species',
		allHref = '#similar-species'
	}: {
		similar: SimilarSpeciesRow[];
		unresolved: UnresolvedSimilarRow[];
		inatStatus: InatSimilarStatus;
		backDays: number;
		returnTo: string;
		context?: SpeciesLocationContext | null;
		open?: boolean;
		accountId?: number | null;
		currentSpeciesName?: string | null;
		/** The page species' Parts of a Bird drawing: part words in notes link to it (td-e4c6dd). */
		partsDiagram?: DiagramId | null;
		/** The page's state (td-84291f); null when the page has no place. */
		area?: SimilarArea | null;
		/** ?similar=all shows every look-alike as before. */
		scope?: 'near' | 'all';
		/** Home's searched place, when the page came from one. */
		originLabel?: string | null;
		/** The two choices' links ($lib/species-context similarScopeHref). */
		nearHref?: string;
		allHref?: string;
	} = $props();

	// td-84291f: look-alikes recorded in the page's state first; the rest fold
	// into "Not recorded in <state>" (never silently dropped). "Anywhere" is
	// the old single list. The choice is a URL parameter, so it works without
	// JavaScript and survives Back and Refresh.
	const region = $derived(area?.kind === 'state' && area.hasData ? area : null);
	const grouped = $derived(region !== null && scope === 'near');
	const recordedRows = $derived(grouped ? similar.filter((r) => r.recorded !== false) : similar);
	const notRecordedRows = $derived(grouped ? similar.filter((r) => r.recorded === false) : []);
	let notRecordedOpen = $state(false);

	const scopeHref = (next: 'near' | 'all') => (next === 'all' ? allHref : nearHref);
	/** The chosen link is inert on a plain click; modified clicks keep their meaning. */
	function stayOnCurrent(next: 'near' | 'all') {
		return (e: MouseEvent) => {
			if (next === scope && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey)
				e.preventDefault();
		};
	}

	const showCard = $derived(
		similar.length > 0 ||
			unresolved.length > 0 ||
			inatStatus === 'no_mapping' ||
			inatStatus === 'error'
	);
</script>

{#snippet row(item: SimilarSpeciesRow)}
	{@const baseHref = speciesLinkHref(item.species_code, { backDays, returnTo, context })}
	{@const href = withReturnTo(baseHref, returnTo, undefined, currentSpeciesName)}
	{@const originId = `species-similar-${encodeURIComponent(item.species_code)}`}
	<div class="similar-row">
		{#if item.photo && item.photo.thumbnail_url}
			<div class="photo-col">
				<a class="thumb-frame" href={item.photo.source_url} target="_blank" rel="noopener">
					<img
						src={item.photo.thumbnail_url}
						alt="Reference photo of {item.com_name}"
						loading="lazy"
						decoding="async"
					/>
				</a>
				<p class="credit muted">
					{item.photo.creator ?? 'Unknown'} ·
					<a href={item.photo.source_url} target="_blank" rel="noopener">source ↗</a>
					{#if item.photo.license_url}
						· <a href={item.photo.license_url} target="_blank" rel="noopener"
							>{item.photo.license_code}</a
						>
					{:else}
						· {item.photo.license_code}
					{/if}
				</p>
			</div>
		{:else}
			<div class="photo-placeholder" aria-hidden="true">
				<span class="placeholder-icon">🪶</span>
			</div>
		{/if}

		<div class="info-col">
			<div class="name-line">
				<a
					id={originId}
					class="species-link path-focus-target"
					{href}
					onclick={navigationAction(accountId, { label: item.com_name, originId })}
				>
					<span class="com-name">{item.com_name}</span>
					<em class="sci-name">{item.sci_name}</em>
				</a>
				<Badge kind={item.seen ? 'seen' : 'need'} label={item.seen ? 'Seen' : 'Need'} />
				{#if grouped && region && item.rare}<span class="rare-tag">Rare in {region.name}</span>{/if}
			</div>

			{#if item.note}
				<p class="diff-note">
					{#if partsDiagram && currentSpeciesName}<PartTermText
							segments={linkPartTerms([item.note], partsDiagram)[0]}
							idPrefix={`part-term-similar-${encodeURIComponent(item.species_code)}`}
							{accountId}
							{returnTo}
							returnLabel={currentSpeciesName}
							ui={{ expandedIds: ['similar-species'] }}
						/>{:else}{item.note}{/if}
				</p>
			{/if}

			<p class="basis muted">
				{#if item.misid_count !== null}
					Misidentified for each other {item.misid_count} time{item.misid_count === 1
						? ''
						: 's'} on iNaturalist
				{:else}
					Flagged confusable from this species&rsquo; own confusion data
				{/if}
			</p>
		</div>
	</div>
{/snippet}

{#if showCard}
	<section class="card">
		<details class="sim-collapse" bind:open>
			<summary><h2 id="similar-species" class="section-target" tabindex="-1">Similar species</h2></summary>
		{#if similar.length > 0}
			{#if region}
				<div class="area-row">
					<span id="similar-area-label">Show</span>
					<span class="area-toggle" role="group" aria-labelledby="similar-area-label">
						<a
							href={scopeHref('near')}
							aria-current={scope === 'near' ? 'true' : undefined}
							onclick={stayOnCurrent('near')}
							data-sveltekit-noscroll
							data-sveltekit-keepfocus>Recorded in {region.name}</a
						>
						<a
							href={scopeHref('all')}
							aria-current={scope === 'all' ? 'true' : undefined}
							onclick={stayOnCurrent('all')}
							data-sveltekit-noscroll
							data-sveltekit-keepfocus>Anywhere</a
						>
					</span>
				</div>
				<p class="area-note muted">
					{#if grouped}
						Look-alikes in eBird’s records for {region.name}, the state {originLabel ??
							'your home'} is in. Any record counts, even a single stray.
					{:else}
						Every look-alike, wherever it occurs.
					{/if}
				</p>
			{:else if area === null}
				<p class="area-note muted">
					<a href="/settings#home-location">Set a home location</a> to see which of these are recorded
					in your state.
				</p>
			{:else if area.kind === 'state'}
				<p class="area-note muted">
					No eBird data is loaded for {area.name}, so all similar species are shown.
				</p>
			{:else}
				<p class="area-note muted">
					Couldn’t tell which state this place is in, so all similar species are shown.
				</p>
			{/if}
			{#if recordedRows.length > 0}
				<div class="similar-list">
					{#each recordedRows as item (item.species_code)}
						{@render row(item)}
					{/each}
				</div>
			{:else if region}
				<p class="state-note muted">None of these look-alikes has been recorded in {region.name}.</p>
			{/if}
			{#if region && notRecordedRows.length > 0}
				<details class="not-recorded" bind:open={notRecordedOpen}>
					<summary>Not recorded in {region.name} ({notRecordedRows.length})</summary>
					<div class="similar-list">
						{#each notRecordedRows as item (item.species_code)}
							{@render row(item)}
						{/each}
					</div>
				</details>
			{/if}
		{/if}
		{#if inatStatus === 'no_mapping'}
			<p class="state-note muted">
				This species couldn’t be matched to iNaturalist’s taxonomy, so no
				misidentification data is available for it.
			</p>
		{:else if inatStatus === 'error'}
			<p class="state-note muted">
				Couldn’t load misidentification data for this species; it will retry
				automatically.
			</p>
		{/if}
		{#if unresolved.length > 0}
			{#if unresolved.length <= 2}
				<p class="unresolved muted">
					iNaturalist observers also confuse this species with
					{#each unresolved as u, i}{i > 0 ? '; ' : ''}<em>{u.inat_sci_name}</em
						>{#if u.inat_com_name}&nbsp;({u.inat_com_name}){/if}{/each} — no matching eBird
					species here.
				</p>
			{:else}
				<details class="unresolved-details">
					<summary class="unresolved muted"
						>{unresolved.length} more confusion partners with no matching eBird species</summary
					>
					<ul class="unresolved-list muted">
						{#each unresolved as u (u.inat_sci_name)}
							<li>
								<em>{u.inat_sci_name}</em>{#if u.inat_com_name}&nbsp;({u.inat_com_name}){/if} —
								{u.misid_count} misidentification{u.misid_count === 1 ? '' : 's'}
							</li>
						{/each}
					</ul>
				</details>
			{/if}
		{/if}
		<p class="ai-attrib muted">
			Confusion data from
			<a href="https://www.inaturalist.org" target="_blank" rel="noopener">iNaturalist</a>
			observer misidentifications · notes AI-generated · verify in the field
		</p>
		</details>
	</section>
{/if}

<style>
	.card {
		background: var(--card);
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 16px;
		margin-bottom: 12px;
	}
	.card h2 {
		font-size: 1.05rem;
		margin: 0;
	}
	.section-target {
		scroll-margin-top: calc(var(--nav-h) + 16px);
	}
	.section-target:focus {
		outline: 3px solid var(--accent);
		outline-offset: 3px;
	}
	.sim-collapse summary {
		min-height: 48px;
		display: flex;
		align-items: center;
		cursor: pointer;
		list-style: none;
	}
	.sim-collapse summary::-webkit-details-marker {
		display: none;
	}
	.sim-collapse summary::after {
		content: '▸';
		margin-left: auto;
		padding-left: 12px;
		color: var(--accent);
		font-size: 1.1em;
	}
	.sim-collapse[open] summary::after {
		content: '▾';
	}
	.state-note {
		font-size: 0.86rem;
		margin: 4px 0 0;
		line-height: 1.4;
	}
	.unresolved {
		font-size: 0.8rem;
		margin: 10px 0 0;
		line-height: 1.4;
	}
	.unresolved-details {
		margin: 10px 0 0;
	}
	.unresolved-details summary {
		cursor: pointer;
	}
	.unresolved-list {
		font-size: 0.8rem;
		margin: 6px 0 0;
		padding-left: 18px;
		line-height: 1.5;
	}
	.area-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 12px;
		margin: 4px 0 0;
		font-weight: 600;
	}
	.area-toggle {
		display: inline-flex;
		flex-wrap: wrap;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--bg);
		padding: 2px;
	}
	.area-toggle a {
		min-height: 48px;
		display: inline-flex;
		align-items: center;
		padding: 0 14px;
		border-radius: 6px;
		color: var(--text);
		text-decoration: none;
	}
	.area-toggle a[aria-current] {
		background: var(--accent);
		color: var(--on-accent);
	}
	@media (hover: hover) {
		.area-toggle a:not([aria-current]):hover {
			text-decoration: underline;
		}
	}
	.area-toggle a:focus-visible {
		outline: 3px solid var(--accent);
		outline-offset: 2px;
	}
	.area-note {
		font-size: 0.84rem;
		margin: 8px 0 4px;
		line-height: 1.4;
	}
	.area-note a {
		color: var(--link);
		text-underline-offset: 2px;
	}
	.rare-tag {
		display: inline-block;
		padding: 1px 8px;
		border: 1px solid var(--border);
		border-radius: 6px;
		font-size: 0.75rem;
		color: var(--text);
	}
	.not-recorded {
		margin: 8px 0 0;
		border-top: 1px solid var(--border);
	}
	.not-recorded > summary {
		min-height: 48px;
		display: flex;
		align-items: center;
		cursor: pointer;
		font-weight: 600;
		color: var(--text);
	}
	.not-recorded > summary {
		list-style: none;
	}
	.not-recorded > summary::-webkit-details-marker {
		display: none;
	}
	/* The card's own trailing arrow (.sim-collapse summary::after) also marks
	   this nested summary; the card is open, so show ▸ while this is closed. */
	.sim-collapse .not-recorded:not([open]) > summary::after {
		content: '▸';
	}
	.ai-attrib a {
		color: var(--link);
		text-underline-offset: 2px;
	}
	.similar-list {
		display: flex;
		flex-direction: column;
	}
	.similar-row {
		display: flex;
		align-items: flex-start;
		gap: 12px;
		padding: 12px 0;
		border-top: 1px solid var(--border);
	}
	.similar-row:first-of-type {
		border-top: none;
	}

	.photo-col {
		flex: 0 0 84px;
		max-width: 84px;
	}
	.thumb-frame {
		display: block;
		width: 84px;
		height: 84px;
		border-radius: 6px;
		overflow: hidden;
		background: var(--border);
		border: 1px solid var(--border);
	}
	.thumb-frame img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
	.thumb-frame:focus-visible {
		outline: 3px solid var(--accent);
		outline-offset: 2px;
	}
	.photo-placeholder {
		flex: 0 0 84px;
		width: 84px;
		height: 84px;
		border-radius: 6px;
		background: var(--bg);
		border: 1px dashed var(--border);
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.placeholder-icon {
		font-size: 1.5rem;
		opacity: 0.4;
	}

	.credit {
		font-size: 0.72rem;
		margin: 6px 0 0;
		overflow-wrap: anywhere;
		line-height: 1.25;
	}
	.credit a {
		color: var(--link);
		text-underline-offset: 2px;
	}

	.info-col {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.name-line {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
	}
	/* Tap target: inline-flex + min-height 48px, align-items: center — the
	   same pattern already used for a.nplace / a.cl in +page.svelte, rather
	   than AGY's baseline-aligned draft (which risked odd vertical alignment
	   against the adjacent Badge). Because the media column already reserves
	   84/96px of row height, growing this link to 48px does not inflate the
	   row's total height in the common case. */
	.species-link {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-height: 48px;
		color: var(--text);
		text-decoration: none;
	}
	.species-link:hover {
		text-decoration: underline;
	}
	.com-name {
		font-weight: 700;
		font-size: 0.98rem;
	}
	.sci-name {
		color: var(--muted);
		font-size: 0.84rem;
		font-style: italic;
	}

	.diff-note {
		font-size: 0.89rem;
		line-height: 1.45;
		color: var(--text);
		margin: 2px 0;
	}

	.basis {
		font-size: 0.78rem;
		margin: 0;
	}
	.ai-attrib {
		font-size: 0.76rem;
		margin: 10px 0 0;
	}
	.muted {
		color: var(--muted);
	}

	@media (min-width: 640px) {
		.photo-col,
		.thumb-frame,
		.photo-placeholder {
			flex: 0 0 96px;
			width: 96px;
			max-width: 96px;
		}
		.thumb-frame,
		.photo-placeholder {
			height: 96px;
		}
	}
</style>
