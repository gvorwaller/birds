<script lang="ts">
	/**
	 * forecast/species → "Reported on <source>" (td-eec7db Phase 3): one card
	 * per source covering the region. Report counts per month (never a
	 * percentage in a cell), the share only in the selected month's caption,
	 * where in the region that month, and the latest reports. Wording rules:
	 * never "likely" or "frequency"; "no reports" never means "not there".
	 */
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { jobsPoll } from '$lib/job-poll.svelte';
	import { watchExternalLoads } from '$lib/external-watch.svelte';
	import { mapsPlaceUrl } from '$lib/geo';
	import type { ExternalSpeciesCard } from '$server/external-sources/reports';
	import type { ExternalQueued } from '$server/external-sources/queue-action';
	import {
		MONTH_LONG,
		externalRegionHref,
		latestCaption,
		monthCaption,
		reportDate,
		reportsText,
		restrictedLabel,
		tripPlanHref,
		whereWhenHref,
		windowLabel
	} from '$lib/external-reports';
	import { LATEST_WINDOW_DAYS, latestOptionLabel, type LatestChoice } from '$lib/time-windows';
	import ReportMonthStrip from './ReportMonthStrip.svelte';
	import ExternalAttribution from './ExternalAttribution.svelte';

	let {
		cards,
		speciesName,
		regionCode,
		regionName,
		canLoad,
		monthHref,
		latestHref,
		formParams = [],
		actionHref = (name: string) => `?/${name}`,
		result = null
	}: {
		cards: ExternalSpeciesCard[];
		speciesName: string;
		regionCode: string;
		regionName: string;
		canLoad: boolean;
		/** The page's own URL with ?month= set; keeps every other parameter. */
		monthHref: (month: number) => string;
		/** td-bb214e: the page's own URL with the Latest window chosen; every other parameter kept. */
		latestHref: (choice: LatestChoice) => string;
		/** The page's content parameters without `latest`, for the no-JS Window form. */
		formParams?: [string, string][];
		/** A same-page POST action URL that keeps the page's content parameters. */
		actionHref?: (name: string) => string;
		result?: { externalQueued?: ExternalQueued; externalError?: string; regionCode?: string | null } | null;
	} = $props();

	let sending = $state<string | null>(null);

	// Loads in progress when the page loaded, anyone's: reload when one ends.
	watchExternalLoads(() => cards.filter((c) => c.active).map((c) => ({ sourceId: c.source.id, regionCode })));

	function liveActive(c: ExternalSpeciesCard) {
		const live = jobsPoll.external.find(
			(j) =>
				j.sourceId === c.source.id &&
				j.regionCode === regionCode &&
				['queued', 'leased', 'staging'].includes(j.status)
		);
		if (live) return live.status === 'queued' ? 'Queued, waiting for the connector.' : 'Loading now.';
		if (c.active) return c.active.status === 'queued' ? 'Queued, waiting for the connector.' : 'Loading now.';
		return null;
	}

	function placeQuery(c: ExternalSpeciesCard, ...parts: (string | null)[]): string {
		return [...parts.filter(Boolean), regionName, c.source.countryName].join(', ');
	}

	/** The source's locality usually names its municipality already ("Finneset, Kabelvåg, Vågan, No"). */
	function whereText(locality: string, place: string | null): string {
		return place && !locality.includes(place) ? `${locality}, ${place}` : locality;
	}

	const LATEST_CHOICES: LatestChoice[] = ['newest', ...LATEST_WINDOW_DAYS];

	function chooseLatest(e: Event) {
		const v = (e.currentTarget as HTMLSelectElement).value;
		const choice = LATEST_CHOICES.find((ch) => String(ch) === v) ?? 'newest';
		void goto(latestHref(choice), { keepFocus: true, noScroll: true });
	}

	function submitter(key: string) {
		return () => {
			sending = key;
			return async ({ update }: { update: (opts?: { reset?: boolean }) => Promise<void> }) => {
				await update({ reset: false });
				sending = null;
				jobsPoll.track(0);
			};
		};
	}
</script>

{#each cards as c (c.source.id)}
	{@const total = c.months ? c.months.reduce((a, b) => a + b, 0) : 0}
	{@const status = liveActive(c)}
	<section class="card" id="ext-reports-{c.source.id}" aria-labelledby="ext-reports-{c.source.id}-title">
		<h2 id="ext-reports-{c.source.id}-title">Reported on {c.source.name}</h2>
		<p class="callout">
			Counts of reports sent to {c.source.name}, not checklist frequency or the chance of seeing this bird.
		</p>

		{#if !c.published || !c.months || !c.monthTotals}
			<p>No {c.source.name} reports are loaded for {regionName} yet.</p>
		{:else}
			{#if total === 0}
				<!-- td-bb214e: count-derived sentences speak of the monthly counts, which can
				     leave out a report Latest lists (a rank-less sighting). -->
				<p>
					The monthly counts for {regionName} in {windowLabel(c.published.windowStart, c.published.windowEnd)} include
					no reports identified as {speciesName}. Some sensitive species are hidden by the source, so this doesn't mean
					it isn't there.{#if c.latest.length > 0}{' '}Reports of it still appear under Latest reports below.{/if}
				</p>
			{:else}
				<p class="lead">
					{reportsText(total)} of {speciesName} in the monthly counts for {regionName},
					{windowLabel(c.published.windowStart, c.published.windowEnd)}. Each cell adds up that month across the whole window.
				</p>
				<ReportMonthStrip
					counts={c.months}
					selected={c.month}
					hrefFor={monthHref}
					label="{speciesName} reports in {regionName}, by month"
				/>
				<p class="caption" aria-live="polite">
					{monthCaption(c.months[c.month - 1], c.monthTotals[c.month - 1], c.month, regionName, speciesName)}
				</p>

				<h3>Where in {MONTH_LONG[c.month - 1]}</h3>
				{#if c.placesScope === 'window'}
					<p class="muted small">
						The monthly counts have no reports of it in {MONTH_LONG[c.month - 1]}.{#if c.places.length > 0}{' '}These are
							the municipalities with the most counted reports across the whole window.{/if}
					</p>
				{/if}
				{#if c.places.length > 0}
					<ol class="places">
						{#each c.places as p (p.name)}
							<li>
								<span class="pname">{p.name}</span>
								<span class="pcount">{reportsText(p.reports)}</span>
								<a class="map" href={mapsPlaceUrl({ name: placeQuery(c, p.name) })} target="_blank" rel="noopener"
									>📍 Map</a
								>
							</li>
						{/each}
					</ol>
				{:else if c.placesScope === 'month'}
					<p class="muted small">
						The monthly counts place its {MONTH_LONG[c.month - 1]} reports only at county level, with no municipality
						given.
					</p>
				{:else}
					<p class="muted small">The monthly counts place every report of it only at county level.</p>
				{/if}
			{/if}

			<!-- Shown even with no reports in the counted months: reports after the
			     window's last complete month are listed too (CODEX1 F1). td-bb214e: read
			     from every stored report, with a Window choice. -->
			<div class="latest-head">
				<h3>Latest reports</h3>
				{#if c.latestControls}
					<form method="GET" action="#ext-reports-{c.source.id}" class="latest-form">
						{#each formParams as [k, v], n (n)}
							<input type="hidden" name={k} value={v} />
						{/each}
						<label>
							<span>Window</span>
							<select name="latest" onchange={chooseLatest}>
								{#each LATEST_CHOICES as ch (ch)}
									<option value={String(ch)} selected={c.latestChoice === ch}>{latestOptionLabel(ch)}</option>
								{/each}
							</select>
						</label>
						<noscript><button type="submit" class="secondary">Show</button></noscript>
					</form>
				{/if}
			</div>
			<p class="muted small" aria-live="polite">
				{latestCaption({
					choice: c.latestChoice,
					shown: c.latest.length,
					total: c.latestTotal,
					regionName,
					end: c.latestControls ? c.published.coverage.end : null,
					basis: c.published.coverage.kind === 'omitted' ? c.published.coverage.basis : null,
					partialFrom: c.latestPartialFrom
				})}
			</p>
			{#if c.latest.length > 0}
				<ul class="latest">
					{#each c.latest as r (r.id)}
						<li>
							<div class="rline">
								<strong>{reportDate(r.observedOn)}</strong>
								<span>{r.count != null ? `${r.count.toLocaleString('en-US')} counted` : 'count not given'}</span>
							</div>
							{#if r.restricted}
								<div class="rline">{r.place}</div>
								<div class="rline muted">{restrictedLabel(c.source.id, c.source.name)}</div>
								<div class="ractions">
									<a href={mapsPlaceUrl({ name: placeQuery(c, r.municipality) })} target="_blank" rel="noopener"
										>📍 Map</a
									>
								</div>
							{:else}
								<div class="rline">{whereText(r.locality ?? '', r.place)}</div>
								{#if r.observer}<div class="rline muted">{r.observer}</div>{/if}
								<div class="ractions">
									{#if r.url}<a href={r.url} target="_blank" rel="noopener">Sighting ↗</a>{/if}
									{#if r.lat != null && r.lon != null}
										<a href={mapsPlaceUrl(r.lat, r.lon)} target="_blank" rel="noopener">📍 Map</a>
										<a href={tripPlanHref(r.locality ?? '', r.lat, r.lon)}>Add to trip</a>
									{:else if r.coarse}
										<a href={mapsPlaceUrl({ name: placeQuery(c, r.municipality) })} target="_blank" rel="noopener"
											>📍 Map</a
										>
									{:else}
										<a
											href={mapsPlaceUrl({ name: placeQuery(c, whereText(r.locality ?? '', r.place)) })}
											target="_blank"
											rel="noopener">📍 Map</a
										>
									{/if}
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			<p class="more">
				<a href={whereWhenHref(c.source.id, regionCode, { month: c.month, seen: 'all' })}
					>Every species in {regionName} in {MONTH_LONG[c.month - 1]} ›</a
				>
			</p>
		{/if}

		{#if status}
			<p class="notice" role="status">{status}</p>
		{:else if c.failed}
			<p class="error">The last load failed{c.failed.error ? `: ${c.failed.error}` : '.'}</p>
		{/if}
		{#if result?.externalError && result.regionCode}
			<p class="error" role="alert">{result.externalError}</p>
		{:else if result?.externalQueued && result.externalQueued.sourceId === c.source.id}
			<p class="notice ok" role="status">
				{result.externalQueued.created ? 'Queued.' : 'Already queued or loading.'} This card fills in when the load
				finishes; progress also shows in
				<a href={externalRegionHref(result.externalQueued.regionCode)}>Hotspots &amp; data</a>.
			</p>
		{/if}
		{#if canLoad && !status && !c.queueable}
			<!-- td-99eebf: a source's counties open for loading one by one (Admin → Sources). -->
			<p class="small not-open">Loading {c.source.name} reports for {regionName} isn't open yet.</p>
		{:else if canLoad && !status}
			{@const key = c.source.id}
			<form method="POST" action={actionHref('queueExternalLoad')} class="reload-form" use:enhance={submitter(key)}>
				<input type="hidden" name="source_id" value={c.source.id} />
				<input type="hidden" name="region_code" value={regionCode} />
				<button type="submit" class={c.published ? 'secondary' : 'primary'} disabled={sending !== null}>
					{sending === key ? 'Queueing…' : c.published ? `Reload ${regionName}` : `Load ${c.source.name} reports for ${regionName}`}
				</button>
			</form>
		{/if}

		{#if c.source.regionLink}
			<p class="small"><a href={c.source.regionLink} target="_blank" rel="noopener">{regionName} on {c.source.name} ↗</a></p>
		{/if}
		{#if c.published}
			<ExternalAttribution
				source={c.source}
				windowStart={c.published.windowStart}
				windowEnd={c.published.windowEnd}
				retrievedAt={c.published.retrievedAt}
				through={c.published.through}
			/>
		{:else}
			<ExternalAttribution source={c.source} />
		{/if}
	</section>
{/each}

<style>
	.card {
		background: var(--card);
		border: 1px solid var(--border);
		border-radius: 10px;
		padding: 16px;
		margin-bottom: 16px;
	}
	h2 {
		font-size: 1.05rem;
		margin: 0 0 10px;
	}
	h3 {
		font-size: 0.95rem;
		margin: 16px 0 6px;
	}
	.callout {
		margin: 0 0 10px;
		padding: 8px 10px;
		border-left: 3px solid var(--info-border);
		background: var(--info-bg);
		color: var(--info-text);
		border-radius: 6px;
		font-size: 0.9rem;
	}
	.lead {
		margin: 0;
	}
	.caption {
		margin: 4px 0 0;
		font-size: 0.92rem;
	}
	.muted {
		color: var(--muted);
	}
	.small {
		font-size: 0.85rem;
		margin: 0 0 6px;
	}
	.places,
	.latest {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.places li {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		padding: 2px 0;
		border-bottom: 1px solid var(--border);
	}
	.places li:last-child,
	.latest li:last-child {
		border-bottom: none;
	}
	.pname {
		flex: 1 1 140px;
		min-width: 0;
	}
	.pcount {
		color: var(--muted);
		font-size: 0.88rem;
		font-variant-numeric: tabular-nums;
	}
	.map,
	.ractions a {
		display: inline-flex;
		align-items: center;
		min-height: 48px;
		padding: 0 4px;
	}
	.latest li {
		padding: 8px 0 0;
		border-bottom: 1px solid var(--border);
	}
	.rline {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 0.92rem;
		overflow-wrap: anywhere;
	}
	.ractions {
		display: flex;
		gap: 12px;
		flex-wrap: wrap;
		font-size: 0.9rem;
	}
	.reload-form {
		margin-top: 12px;
	}
	.latest-head {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		justify-content: space-between;
		gap: 4px 12px;
		margin: 16px 0 6px;
	}
	.latest-head h3 {
		margin: 0;
	}
	.latest-form {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 8px;
	}
	.latest-form label {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 0.85rem;
	}
	.latest-form select {
		min-height: 48px;
		font-size: 16px;
		max-width: 100%;
	}
	.more {
		margin: 8px 0 0;
	}
	.more a {
		display: inline-flex;
		align-items: center;
		min-height: 48px;
	}
	button.primary,
	button.secondary {
		min-height: 48px;
		padding: 6px 14px;
		border-radius: 8px;
		cursor: pointer;
		max-width: 100%;
	}
	button.primary {
		border: none;
		background: var(--accent);
		color: var(--on-accent);
		font-size: 0.95rem;
	}
	button.secondary {
		background: var(--card);
		color: var(--accent);
		border: 1px solid var(--accent);
		font-size: 0.88rem;
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.notice {
		margin: 8px 0;
		color: var(--muted);
	}
	.notice.ok {
		color: var(--accent);
	}
	.error {
		color: var(--danger);
		font-weight: 600;
		margin: 8px 0;
	}
</style>
