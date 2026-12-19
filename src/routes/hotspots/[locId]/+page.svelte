<script lang="ts">
  import Badge from "$components/Badge.svelte";
  import DistanceUnitToggle from "$components/DistanceUnitToggle.svelte";
  import { enhance } from "$app/forms";
  import { page } from "$app/state";
  import PathNavigation from "$components/PathNavigation.svelte";
  import { canonicalHref, withReturnTo, type NavigationUiState } from "$lib/navigation-context";
  import { navigationAction } from "$lib/navigation-context.svelte";
  import { hotspotForecastHref } from "$lib/place-forecast";
  import { hotspotMapHref } from "$lib/ebird-map";
  import { speciesLinkHref } from "$lib/species-context";
  import { jobsPoll } from "$lib/job-poll.svelte";
  import { jobPresentationText } from "$lib/job-presentation";
  import {
    formatDistance,
    mapsDirectionsUrl,
    mapsPlaceUrl,
    type DistanceUnit,
  } from "$lib/geo";
  import { goto } from "$app/navigation";
  import {
    HOTSPOT_RECENT_LISTS,
    HOTSPOT_RECENT_LIST_LABEL,
    HOTSPOT_RECENT_LIST_MEANING,
    filterRecentDays,
    hotspotRecentListHref,
    parseHotspotRecentList,
    recentListCounts,
  } from "$lib/hotspot-recent-list";
  import type { ActionData, PageData } from "./$types";

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  let { data, form }: { data: PageData; form: ActionData } = $props();
  let distanceUnit = $state<DistanceUnit>("mi");
  let loadBusy = $state(false);
  let areaBusy = $state(false);
  // Monthly list default view is capped for scanability; expansion exposes
  // EVERY row — never a hidden reduction (cs.md, CODEX1 on 84a1c4b).
  let showAllMonthly = $state(false);
  const MONTHLY_PREVIEW = 60;

  // In-place progress = the SAME jobsPoll store as the app-wide chip
  // (GROK pin: one progress channel, survives refresh).
  const myJob = $derived(
    jobsPoll.active.find((j) => (j.locCodes ?? []).includes(data.locId)) ?? null,
  );
  $effect(() => {
    const q = form && "queued" in form && form.queued ? form.queued : null;
    if (q) jobsPoll.track(q.jobId);
  });

  function tabHref(tab: "recent" | "monthly", extra: Record<string, string> = {}): string {
    const p = new URLSearchParams(page.url.searchParams);
    p.delete("returnTo");
    p.delete("returnLabel");
    if (tab === "monthly") {
      p.set("tab", "monthly");
      p.set("month", extra.month ?? String(data.month));
    } else {
      p.delete("tab");
      if (extra.back) p.set("back", extra.back);
    }
    return withReturnTo(`/hotspots/${data.locId}?${p}`, data.returnLink.href, undefined, data.returnLink.label);
  }

  // --- Recent reports All / Need / Seen lens (td-3aadc3) --------------------
  // `?list=` is untracked by the loader (hotspot-loader-url-tracking.test.ts),
  // so switching lens reuses the loaded reports and makes no eBird call. All
  // is the default and renders exactly the list this page always had.
  const listParse = $derived(parseHotspotRecentList(page.url.searchParams));
  const recentList = $derived(listParse.list);
  const recentCounts = $derived(recentListCounts(data.days));
  const shownDays = $derived(filterRecentDays(data.days, recentList));
  // Self-heal a hand-edited or stale value back to the canonical All URL, the
  // way Home drops a bad lens; idempotent because the repair removes it.
  $effect(() => {
    if (listParse.valid) return;
    goto(hotspotRecentListHref(page.url, "all"), {
      keepFocus: true,
      noScroll: true,
      replaceState: true,
    }).catch(() => {});
  });

  function actionHref(name: "load_hotspot" | "load_area_hotspots"): string {
    const params = new URLSearchParams(page.url.searchParams);
    params.delete(`/${name}`);
    const query = params.toString();
    return `?/${name}${query ? `&${query}` : ""}`;
  }

  // Shared helpers prefer the stored google_place_id, then coords (GROK).
  const mapPlace = $derived({
    name: data.locName,
    lat: data.lat,
    lng: data.lng,
    google_place_id: data.googlePlaceId,
  });
  const mapsHref = $derived(
    data.googlePlaceId || (data.lat != null && data.lng != null)
      ? mapsPlaceUrl(mapPlace)
      : null,
  );
  const directionsHref = $derived(
    data.googlePlaceId || (data.lat != null && data.lng != null)
      ? mapsDirectionsUrl(mapPlace)
      : null,
  );
  const forecastHref = $derived(
    hotspotForecastHref({ locId: data.locId, locName: data.locName, lat: data.lat, lng: data.lng, month: data.month, returnTo: page.url.pathname + page.url.search + page.url.hash }),
  );
  const currentCanonical = $derived(canonicalHref(page.url.pathname + page.url.search + page.url.hash) ?? `/hotspots/${data.locId}`);
  function adopt(label: string, originId: string) {
    return (event: MouseEvent) => navigationAction(data.user?.id, { label, originId, ui: { expanded: showAllMonthly } })(event);
  }
  // td-c52c37: the loaded-history species count opens the Field Guide list.
  const speciesListLink = $derived(
    data.speciesListHref
      ? withReturnTo(data.speciesListHref, page.url.pathname + page.url.search + page.url.hash, undefined, data.locName ?? data.locId)
      : null,
  );
  function speciesHref(code: string, source: string): string {
    const context = data.lat != null && data.lng != null
      ? { lat: data.lat, lng: data.lng, distKm: 50, label: data.locName ?? data.locId }
      : null;
    return withReturnTo(speciesLinkHref(code, { backDays: data.back, returnTo: source, context }), source, undefined, data.locName ?? data.locId);
  }
  function restoreNavigation(state: { originId: string | null; focusId: string | null; ui: NavigationUiState | null }) {
    if (state.ui?.expanded) showAllMonthly = true;
  }
  // Existing planner contract: place + lat + lng (GROK veto on locId param).
  const tripHref = $derived(
    data.lat != null && data.lng != null && data.locName
      ? `/trips/plan?place=${encodeURIComponent(data.locName)}&lat=${data.lat.toFixed(5)}&lng=${data.lng.toFixed(5)}`
      : null,
  );

  function dayLabel(date: string): string {
    const d = new Date(`${date}T12:00:00`);
    return isNaN(d.getTime())
      ? date
      : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  function pct(freq: number): string {
    if (freq === 0) return "0%";
    if (freq < 0.01) return "<1%";
    return `${Math.round(freq * 100)}%`;
  }
</script>

<svelte:head>
  <title>{data.locName ?? data.locId} — birds</title>
</svelte:head>

<div class="page">
  <header class="page-head">
    <PathNavigation accountId={data.user?.id} label={data.locName ?? data.locId} href={page.url.pathname + page.url.search + page.url.hash} fallbackHref={data.returnLink.href} fallbackLabel={data.returnLink.label} hasExplicitSource={data.returnLink.href !== "/"} onRestore={restoreNavigation} />
    <h1>
      {data.locName ?? data.locId}
      {#if data.verified}<Badge kind="notable" label="eBird hotspot" />{/if}
    </h1>
    {#if !data.verified}
      <!-- Phase 8B: discovery labels a non-verified location this way, known to
           this page or not; the label must survive selection so it is never
           read as a hotspot. -->
      <p class="unverified-label" role="status"><strong>reported location — hotspot status unverified</strong></p>
    {/if}
    <p class="sub">
      {#if data.countyName}{data.countyName}{#if data.stateName},
          {data.stateName}{/if}{:else if data.stateName}{data.stateName}{/if}
      {#if data.distanceKm != null}
        · {formatDistance(data.distanceKm, distanceUnit)}
        <DistanceUnitToggle bind:unit={distanceUnit} /> from home
      {/if}
      {#if data.numSpeciesAllTime != null}
        · {data.numSpeciesAllTime} species all-time{#if speciesListLink}
          <a
            id="hotspot-all-time-species-list"
            class="specieslist path-focus-target"
            href={speciesListLink}
            aria-label="See species in this hotspot's loaded history in the Field Guide; this list may differ from the eBird all-time count"
            onclick={adopt("Field guide", "hotspot-all-time-species-list")}
            >see loaded history →</a
          >
        {/if}
      {/if}
      {#if data.numChecklistsAllTime != null}
        · {data.numChecklistsAllTime.toLocaleString()} checklists all-time
      {/if}
    </p>
    {#if data.verified && data.venueTypes.length > 0}
      <p class="venues">
        {#each data.venueTypes as v (v)}<span class="venue">{v}</span>{/each}
      </p>
    {/if}
  </header>

  {#if !data.known || !data.verified}
    <!-- Unverified (known from place data or not): a plain recovery state. No
         place-type chips, no eBird hotspot link, no map/trip/route actions and
         no hotspot data tabs: none of them may read as a verified hotspot. -->
    <section class="card">
      {#if form && "error" in form && form.error}<p class="err" role="alert">{form.error}</p>{/if}
      <p class="muted">
        {#if data.known}
          This name comes from place data and does not verify that the ID is a
          public eBird hotspot.
        {:else}
          This location has no stored place details yet.
        {/if}
        Verify it with eBird before loading historical data.
      </p>
      <p class="muted">
        Choosing “Verify hotspot and load history” asks eBird whether this ID is a
        hotspot and, only if it is, queues its history. This verifies eBird hotspot
        identity only; it does not establish public access.
      </p>
      {#if data.isViewer}
        <p class="muted">Viewer accounts cannot verify or queue historical loads.</p>
      {/if}
      {#if !data.isViewer}
        {#if data.hasApiKey}
          <form method="POST" action={actionHref("load_hotspot")} use:enhance={() => {
            loadBusy = true;
            return async ({ update }) => {
              await update();
              loadBusy = false;
            };
          }}>
            <input type="hidden" name="back" value={data.back} />
            <input type="hidden" name="tab" value={data.tab} />
            <input type="hidden" name="returnTo" value={data.returnLink.href} />
            <button type="submit" disabled={loadBusy}>
              {loadBusy ? "Verifying…" : form && "verificationRequired" in form ? "Retry verification" : "Verify hotspot and load history"}
            </button>
          </form>
        {:else}
          <p class="muted">Add an eBird API key in <a href="/settings">Settings</a> to verify this hotspot.</p>
        {/if}
      {/if}
    </section>
  {:else}
    <section class="card actions">
      {#if mapsHref}<a class="act" href={mapsHref} target="_blank" rel="noopener">🗺 Maps</a>{/if}
      {#if directionsHref}<a class="act" href={directionsHref} target="_blank" rel="noopener">🚗 Directions</a>{/if}
      {#if data.lat != null && data.lng != null}
        <a class="act" href={forecastHref}>📅 Forecast my needs here</a>
      {:else}
        <span class="muted forecast-choice">This location has no verified coordinates for a forecast. <a href={forecastHref}>Choose location for forecast</a>.</span>
      {/if}
      {#if tripHref}<a class="act" href={tripHref}>🧭 Add to trip</a>{/if}
      <!-- A hotspot's eBird page has the birder-written About section (how to
           bird here, parking, fees); eBird's API doesn't carry it (td-39d567). -->
      <a class="act" href={`https://ebird.org/hotspot/${data.locId}`} target="_blank" rel="noopener"
        >{data.verified ? "About this hotspot on eBird ↗" : "eBird ↗"}</a
      >
    </section>

    <section class="card">
      <h2>Historical data</h2>
      {#if form && "error" in form && form.error}<p class="err" role="alert">{form.error}</p>{/if}
      {#if form && "queued" in form && form.queued}
        <p class="ok">
          {form.queued.deduped ? "This request matches an existing load." : "History load requested."}
        </p>
        {#if "staleVerification" in form.queued && form.queued.staleVerification}
          <p class="muted" role="status">eBird verification could not be refreshed; this load uses cached hotspot identity and should be reverified later.</p>
        {/if}
      {/if}
      {#if myJob}
        <p class="progress">{jobPresentationText(myJob.presentation, myJob.progress)}
          <a href="/forecast/data#background-work">details</a>
        </p>
      {:else if data.freq}
        <p>
          Loaded {data.freq.beginYear}–{data.freq.endYear} ·
          {data.freq.nSpecies} species{#if speciesListLink}
            <a
              id="hotspot-species-list"
              class="specieslist path-focus-target"
              href={speciesListLink}
              aria-label={`See the ${data.freq.nSpecies} species recorded here in the Field Guide`}
              onclick={adopt("Field guide", "hotspot-species-list")}
              >see them →</a
            >{/if} ·
          {data.freq.totalChecklists.toLocaleString()} checklists ·
          {#if data.freq.current}<Badge kind="seen" label="current" />{:else}<Badge
              kind="stale"
              label="outdated"
            />{/if}
        </p>
      {:else}
        <p class="muted">
          No historical data loaded for this hotspot yet — load it to unlock
          the Monthly view.
        </p>
      {/if}
      {#if data.lastLoadFailed && !myJob}
        <p class="err" role="alert">
          The last load for this hotspot failed{data.isViewer
            ? "."
            : " — you can retry below."}
        </p>
      {/if}
      {#if data.verified && !data.isViewer && !myJob}
        <form
          method="POST"
          action={actionHref("load_hotspot")}
          use:enhance={() => {
            loadBusy = true;
            return async ({ update }) => {
              await update();
              loadBusy = false;
            };
          }}
        >
          {#if data.freq}<input type="hidden" name="force" value="1" />{/if}
          <input type="hidden" name="back" value={data.back} />
          <input type="hidden" name="tab" value={data.tab} />
          <input type="hidden" name="returnTo" value={data.returnLink.href} />
          <button type="submit" disabled={loadBusy}>
            {loadBusy
              ? "Queuing…"
              : data.lastLoadFailed
                ? "↻ Retry load"
                : data.freq
                  ? "↻ Refresh historical data"
                  : "⬇ Load historical data"}
          </button>
          <span class="muted">
            Fetches ~10 years of eBird checklist frequencies in the background.
          </span>
        </form>
      {/if}
      {#if !data.isViewer && data.sweepArea}
        <!-- Loading one hotspot at a time leaves patchy coverage; sweeping the
             whole county is the systematic unit (td-372d2a). -->
        <form
          method="POST"
          action={actionHref("load_area_hotspots")}
          use:enhance={() => {
            areaBusy = true;
            return async ({ update }) => {
              await update();
              areaBusy = false;
            };
          }}
        >
          <input type="hidden" name="area" value={data.sweepArea.code} />
          <button type="submit" class="secondary" disabled={areaBusy}>
            {areaBusy
              ? "Queuing…"
              : `⬇ Load every hotspot in ${data.sweepArea.name}`}
          </button>
          <span class="muted">
            Queues the ones that aren't loaded yet — skips anything current.
          </span>
        </form>
      {/if}
    </section>

    <nav class="tabs" aria-label="Hotspot data">
      <a href={tabHref("recent")} class:active={data.tab === "recent"}>Recent</a>
      <a href={tabHref("monthly")} class:active={data.tab === "monthly"}>Monthly</a>
    </nav>

    {#if data.tab === "recent"}
      <section class="card">
        <div class="card-head">
          <h2>Recent reports</h2>
          <span class="backs">
            {#each [7, 14, 30] as b (b)}
              <a
                class="backopt"
                class:on={data.back === b}
                href={tabHref("recent", { back: String(b) })}>{b}d</a
              >
            {/each}
          </span>
        </div>
        {#if data.recentStale}
          <p class="muted">⚠ Showing cached reports — eBird was unreachable.</p>
        {/if}
        {#if !data.hasApiKey}
          <p class="muted">
            An eBird API key is required for live reports — add one in
            <a href="/settings">Settings</a>.
          </p>
        {:else if data.recentError}
          <p class="err">{data.recentError}</p>
        {:else if data.days.length === 0}
          <p class="muted">
            No reports in the last {data.back} days —
            {#if data.back === 7}<a href={tabHref("recent", { back: "14" })}
                >widen to 14 days</a
              >{:else if data.back === 14}<a href={tabHref("recent", { back: "30" })}
                >widen to 30 days</a
              >{:else}try the <a href={tabHref("monthly")}>Monthly view</a> for
              what's typical here{/if}.
          </p>
        {:else}
          <!-- Plain links, like Home's and the Field Guide's scope pills: they
               work without JavaScript, and with it they are a client-side
               navigation the loader ignores (`list` is untracked), so no
               eBird call is made. -->
          <nav class="list-scope" aria-label="Recent reports: All, Need or Seen">
            {#each HOTSPOT_RECENT_LISTS as l (l)}
              <a
                id={`hotspot-list-${l}`}
                class:current={recentList === l}
                href={hotspotRecentListHref(page.url, l)}
                aria-current={recentList === l ? "true" : undefined}
                title={HOTSPOT_RECENT_LIST_MEANING[l]}
                data-sveltekit-preload-data="tap"
                data-sveltekit-noscroll
                data-sveltekit-keepfocus
                ><span class="list-mark" aria-hidden="true"
                  >{recentList === l ? "●" : "○"}</span
                >{HOTSPOT_RECENT_LIST_LABEL[l]} <span class="list-count">{recentCounts[l]}</span></a
              >
            {/each}
          </nav>
          <p class="muted">
            The most recent report of each species — one row per species
            (eBird's recent feed shows latest sightings, not every
            checklist). The link opens the checklist it came from.
          </p>
          {#if shownDays.length === 0}
            <p class="muted" role="status">
              {#if recentList === "seen" && data.seenCount === 0}
                Your life list is empty, so every species here counts as a
                need. Sync or import it in <a href="/settings">Settings</a>.
              {:else if recentList === "seen"}
                None of your seen species were reported here in the last
                {data.back} days.
              {:else}
                None of the species reported here in the last {data.back} days
                are needs.
              {/if}
              {#if data.back < 30}
                <a href={tabHref("recent", { back: data.back === 7 ? "14" : "30" })}
                  >Widen to {data.back === 7 ? 14 : 30} days</a
                > or <a href={hotspotRecentListHref(page.url, "all")}>show All</a>.
              {:else}
                <a href={hotspotRecentListHref(page.url, "all")}>Show All</a>.
              {/if}
            </p>
          {/if}
          {#each shownDays as day (day.date)}
            <h3 class="day">{dayLabel(day.date)}</h3>
            <ul class="obs">
              {#each day.reports as sp (sp.speciesCode)}
                <li class="path-focus-target" id={`hotspot-recent-${sp.speciesCode}`}>
                  <a href={speciesHref(sp.speciesCode, currentCanonical)} onclick={adopt(sp.comName, `hotspot-recent-${sp.speciesCode}`)}
                    >{sp.comName}</a
                  >
                  {#if sp.howMany != null && sp.howMany > 1}<span class="muted"
                      >×{sp.howMany}</span
                    >{/if}
                  {#if sp.time}<span class="muted">{sp.time}</span>{/if}
                  {#if sp.need}<Badge kind="need" label="Need" />{:else}<Badge
                      kind="seen"
                      label="Seen"
                    />{/if}
                  {#if sp.unconfirmed}<span class="unconf">Unconfirmed</span>{/if}
                  {#if sp.subId}
                    <a
                      class="cl"
                      href={`https://ebird.org/checklist/${sp.subId}`}
                      target="_blank"
                      rel="noopener">checklist ↗</a
                    >
                  {/if}
                </li>
              {/each}
            </ul>
          {/each}
        {/if}
      </section>
    {:else}
      <section class="card">
        <h2>Monthly likelihood</h2>
        {#if !data.freq}
          <p class="muted">
            Load historical data above to see month-by-month likelihood for
            this hotspot.
          </p>
        {:else if data.monthly}
          <div class="months">
            {#each MONTHS as name, i (name)}
              {@const m = i + 1}
              {@const r = data.monthly.year[i]}
              <a
                class="month"
                class:on={m === data.month}
                href={tabHref("monthly", { month: String(m) })}
              >
                <span class="mname">{name}</span>
                <span class="mcount">{r ? r.likely + r.possible : 0}</span>
              </a>
            {/each}
          </div>
          <p class="muted">
            Needs likely+possible per month · based on
            {data.freq.totalChecklists.toLocaleString()} checklists
            {data.freq.beginYear}–{data.freq.endYear}.
          </p>
          {#if data.monthly.species.length === 0}
            <p class="muted">Nothing recorded here in {MONTHS[data.month - 1]}.</p>
          {:else}
            <ul class="mspecies">
              {#each showAllMonthly ? data.monthly.species : data.monthly.species.slice(0, MONTHLY_PREVIEW) as sp (sp.speciesCode)}
                {@const mapHref = hotspotMapHref(sp.speciesCode, data.lat, data.lng)}
                <li class="path-focus-target" id={`hotspot-monthly-${sp.speciesCode}`}>
                  <a href={speciesHref(sp.speciesCode, canonicalHref(tabHref("monthly", { month: String(data.month) })) ?? currentCanonical)} onclick={adopt(sp.comName, `hotspot-monthly-${sp.speciesCode}`)}
                    >{sp.comName}</a
                  >
                  <span class="muted">{pct(sp.freq)}{sp.lowSample ? "†" : ""}</span>
                  {#if sp.need}<Badge kind="need" label="Need" />{:else}<Badge
                      kind="seen"
                      label="Seen"
                    />{/if}
                  {#if mapHref}
                    <!-- td-f5b8a3: dates and checklists live on eBird's map. -->
                    <a
                      class="cl"
                      href={mapHref}
                      target="_blank"
                      rel="noopener"
                      aria-label={`eBird map: ${sp.comName} at ${data.locName ?? "this hotspot"}, all years (opens eBird)`}
                      >eBird map ↗</a
                    >
                  {/if}
                </li>
              {/each}
            </ul>
            {#if data.monthly.species.length > MONTHLY_PREVIEW}
              <button
                type="button"
                class="showall"
                onclick={() => (showAllMonthly = !showAllMonthly)}
              >
                {showAllMonthly
                  ? `Show the top ${MONTHLY_PREVIEW}`
                  : `Show all ${data.monthly.species.length} species`}
              </button>
            {/if}
            <p class="muted">† = few checklists that month — treat as a hint.</p>
            {#if hotspotMapHref("x", data.lat, data.lng)}
              <p class="muted">
                “eBird map ↗” opens eBird's map of that species here
                with every year shown; its points open the dates and checklists.
              </p>
            {/if}
          {/if}
        {/if}
      </section>
    {/if}
  {/if}

  <p class="attribution">
    Data from
    <a href="https://ebird.org" target="_blank" rel="noopener">eBird.org</a>
  </p>
</div>

<style>
  .unverified-label {
    margin: 4px 0 8px;
    color: var(--text);
  }
  .page {
    max-width: 860px;
    margin: 0 auto;
    padding: 16px;
  }
  .page-head {
    margin: 4px 0 16px;
  }
  h1 {
    font-size: 1.4rem;
  }
  .sub,
  .muted {
    color: var(--muted);
    font-size: 0.89rem;
  }
  .venues {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 6px;
  }
  .venue {
    padding: 2px 10px;
    border-radius: 12px;
    font-size: 0.78rem;
    font-weight: 600;
    background: var(--accent-soft);
    color: var(--tag-text);
    border: 1px solid var(--tag-border);
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 16px;
    margin-bottom: 12px;
  }
  .card h2 {
    font-size: 1.05rem;
    margin-bottom: 8px;
  }
  /* Action bar: stacked full-width <640px, 2-col ≥640 (GROK pin). */
  .actions {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
  }
  @media (min-width: 640px) {
    .actions {
      grid-template-columns: 1fr 1fr;
    }
  }
  .act {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 48px;
    padding: 10px 14px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    color: var(--accent);
    font-weight: 600;
    text-decoration: none;
    background: var(--bg);
  }
  .card form {
    display: flex;
    gap: 10px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 10px;
  }
  .card form button {
    min-height: 48px;
    padding: 10px 18px;
    border-radius: 8px;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
  }
  .card form button:disabled {
    opacity: 0.5;
  }
  .progress {
    font-weight: 600;
  }
  .ok {
    color: var(--seen-text);
  }
  .err {
    color: var(--danger);
  }
  /* Two-tab bar (GROK-pinned: not <details>, not ForecastTabs reuse). */
  .tabs {
    display: flex;
    gap: 6px;
    margin: 0 0 12px;
  }
  .tabs a {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 48px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-weight: 600;
    color: var(--text);
    text-decoration: none;
    background: var(--card);
  }
  .tabs a.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .backs {
    display: flex;
    gap: 6px;
  }
  .backopt {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 48px;
    min-width: 48px;
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-weight: 600;
    color: var(--text);
    text-decoration: none;
  }
  .backopt.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  /* Same pills as Home's and the Field Guide's All / Need / Seen scope, but
     sharing the row equally: inside this card at phone width the standard
     padding wrapped Seen onto a second line. */
  .list-scope {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 12px 0 8px;
  }
  .list-scope a {
    flex: 1 1 0;
    justify-content: center;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 48px;
    padding: 8px 6px;
    font-size: 0.94rem;
    border: 1px solid var(--border);
    border-radius: 24px;
    background: var(--bg);
    color: var(--text);
    font-weight: 600;
    text-decoration: none;
  }
  /* The selected lens differs in shape (filled mark, heavier border), not colour alone. */
  .list-scope a.current {
    border: 2px solid var(--accent);
    background: var(--card);
    color: var(--accent);
  }
  .list-scope a:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }
  .list-count {
    font-weight: 400;
  }
  .day {
    font-size: 0.82rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    margin: 14px 0 6px;
  }
  .obs {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .obs li {
    display: flex;
    gap: 8px;
    align-items: center;
    min-height: 48px;
    flex-wrap: wrap;
    border-top: 1px solid var(--border);
  }
  .obs a {
    color: inherit;
    font-weight: 600;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    min-height: 48px;
  }
  .obs a.cl,
  .mspecies a.cl {
    margin-left: auto;
    color: var(--accent);
    font-weight: 600;
    font-size: 0.82rem;
    white-space: nowrap;
  }
  .showall {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-height: 48px;
    margin-top: 8px;
    padding: 10px 14px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    background: var(--bg);
    color: var(--accent);
    font-weight: 600;
  }
  .unconf {
    padding: 1px 8px;
    border-radius: 6px;
    font-size: 0.72rem;
    font-weight: 700;
    background: #fde8c8;
    color: #5f3700; /* 8.7:1 on #fde8c8 — AAA (GROK: #724200 was 6.9:1) */
  }
  /* 4-col until 640px: at 320px viewport the inner card is ~256px wide, so
     6 columns would give ~38px cells — under the 48px floor (GROK). */
  .months {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
    margin-bottom: 8px;
  }
  @media (min-width: 640px) {
    .months {
      grid-template-columns: repeat(12, 1fr);
    }
  }
  .month {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 48px;
    border: 1px solid var(--border);
    border-radius: 8px;
    text-decoration: none;
    color: var(--text);
  }
  .month.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  .mname {
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
  }
  .mcount {
    font-size: 0.85rem;
    font-weight: 600;
  }
  .mspecies {
    list-style: none;
    padding: 0;
    margin: 8px 0 0;
  }
  .mspecies li {
    display: flex;
    gap: 10px;
    align-items: center;
    min-height: 48px;
    border-top: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .mspecies a {
    color: inherit;
    font-weight: 600;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    min-height: 48px;
  }
  @media (hover: hover) {
    .obs a:hover,
    .mspecies a:hover {
      color: var(--accent);
    }
    .act:hover {
      background: var(--accent);
      color: var(--on-accent);
    }
  }
  .attribution {
    text-align: center;
    color: var(--muted);
    font-size: 0.78rem;
    padding: 20px 0 8px;
  }
  .attribution a {
    color: var(--muted);
  }
  .specieslist {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    padding: 0 4px;
    color: var(--link);
    font-weight: 600;
    white-space: nowrap;
  }
</style>
