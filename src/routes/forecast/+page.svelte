<script lang="ts">
  import { enhance } from "$app/forms";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { tick } from "svelte";
  import ForecastTabs from "$components/ForecastTabs.svelte";
  import Skeleton from "$components/Skeleton.svelte";
  import ProgressBar from "$components/ProgressBar.svelte";
  import MapLink from "$components/MapLink.svelte";
  import MapPicker, { type PickedLocation } from "$components/MapPicker.svelte";
  import MonthPicker from "$components/MonthPicker.svelte";
  import ObsMap, { type ObsPoint } from "$components/ObsMap.svelte";
  import { formatDistance, mapsPlaceUrl } from "$lib/geo";
  import { jobsPoll } from "$lib/job-poll.svelte";
  import { jobPresentationText } from "$lib/job-presentation";
  import { speciesLinkHref } from "$lib/species-context";
  import { shouldEnhanceSectionLink } from "$lib/section-navigation";
  import { SPECIES_DEFAULT_BACK_DAYS } from "$lib/time-windows";
  import PathNavigation from "$components/PathNavigation.svelte";
  import ExternalNearCard from "$components/external/ExternalNearCard.svelte";
  import Badge from "$components/Badge.svelte";
  import OnThisPage, { jumpToSection, type OnPageSection } from "$components/OnThisPage.svelte";
  import {
    FORECAST_LISTS,
    FORECAST_LIST_FOR,
    FORECAST_LIST_LABEL,
    FORECAST_LIST_MEANING,
    FORECAST_LIST_NOUN,
    forecastListHref,
  } from "$lib/forecast-list";
  import type { ActionData, PageData } from "./$types";

  let { data, form }: { data: PageData; form: ActionData } = $props();


  // Streamed forecast analysis (Gaylon 2026-08-31): the shell renders at once
  // and this fills in behind a skeleton — on a full document load there is no
  // client-side navigation for the nav bar to hook, so the skeleton IS the
  // loading indicator. Last resolved value is retained per query so a
  // jobsPoll invalidateAll never blanks a populated result.
  type AnalysisRes = Awaited<NonNullable<typeof data.analysis>>;
  let analysisView = $state<{ key: string; res: AnalysisRes } | null>(null);
  const analysisKey = $derived(
    `${data.location?.lat ?? ""},${data.location?.lng ?? ""}|${data.month}|${data.dist}`,
  );
  $effect(() => {
    const key = analysisKey;
    const pr = data.analysis;
    if (!pr) {
      analysisView = null;
      return;
    }
    let alive = true;
    void pr.then((res) => {
      if (alive) analysisView = { key, res };
    });
    return () => {
      alive = false;
    };
  });
  const analysis = $derived(
    analysisView?.key === analysisKey ? analysisView.res : null,
  );
  const view = $derived(analysis?.ok ? analysis.data.view : null);
  // All / Need / Seen (td-a8ebec). The pills follow the address at once; the
  // results keep the list they were read for until the new one arrives, so
  // their wording comes from the view, never from the address.
  const shownList = $derived(view?.list ?? data.list);
  const listUpdating = $derived(view != null && view.list !== data.list);
  const countyNeeds = $derived(analysis?.ok ? analysis.data.countyNeeds : []);
  const analysisError = $derived(analysis && !analysis.ok ? analysis.error : null);
  // Other sources near the point (td-46fff6): the card renders with the
  // shell; a source covering eBird's region with nothing loaded arrives
  // with the analysis.
  const externalUnloaded = $derived(analysis?.ok ? analysis.data.externalUnloaded : []);
  const externalPointers = $derived(
    data.externalNear
      .filter((c) => c.reports > 0)
      .map((c) => ({
        id: c.source.id,
        name: c.source.name,
        needs: c.species.filter((s) => !s.seen).length,
        species: c.species.length,
      })),
  );
  /** Analysis requested but not yet settled — render reserved space. */
  const analysisPending = $derived(data.analysis != null && analysis == null);
  let showPicker = $state(false);
  let picked = $state<PickedLocation | null>(null);
  let pickOnMapButton = $state<HTMLButtonElement | undefined>();
  let pickerHeading = $state<HTMLHeadingElement | undefined>();
  const pickerId = "forecast-location-picker";
  const returnLabel = $derived(page.url.searchParams.get("returnLabel") ?? "");

  async function openPicker() {
    showPicker = true;
    await tick();
    pickerHeading?.focus({ preventScroll: true });
    pickerHeading?.scrollIntoView({ block: "start" });
  }

  async function dismissPicker() {
    showPicker = false;
    picked = null;
    await tick();
    pickOnMapButton?.focus();
  }

  function usePicked() {
    if (!picked) return;
    const p = new URLSearchParams();
    p.set("lat", picked.lat.toFixed(5));
    p.set("lng", picked.lng.toFixed(5));
    p.set("loc", picked.label);
    p.set("month", String(data.month));
    p.set("dist", String(data.dist));
    if (data.list !== "need") p.set("list", data.list);
    if (data.returnLink.href !== "/") p.set("returnTo", data.returnLink.href);
    if (returnLabel) p.set("returnLabel", returnLabel);
    showPicker = false;
    picked = null;
    goto(`/forecast?${p.toString()}`);
  }

  const nearPlaceholder = $derived(
    data.location && !data.placeQuery
      ? data.originKind === "home"
        ? `${data.location.label} (saved home)`
        : data.location.label
      : "City, county, park, or address — anywhere",
  );

  // Species links carry a returnTo (so "← Forecast" comes back here with the
  // same place/month) plus the forecast origin as location context, so the
  // species page reports on the area being forecast — same pattern as Home.
  const returnTo = $derived(page.url.pathname + page.url.search + page.url.hash);
  function speciesHref(code: string): string {
    return speciesLinkHref(code, {
      backDays: SPECIES_DEFAULT_BACK_DAYS,
      returnTo,
      context: data.location
        ? {
            lat: data.location.lat,
            lng: data.location.lng,
            distKm: data.dist,
            label: data.location.label,
          }
        : null,
    });
  }

  let loading = $state(false);
  let loadingLoc = $state<string | null>(null);
  let showAllUnloaded = $state(false);
  const UNLOADED_PREVIEW = 30;
  // Choose-list order: the deterministic suggested mix leads, the rest keep
  // distance order (GROK Phase-2 pin: order the list with view.suggested or
  // stop shipping it — it was a dead payload). Rows in the mix get a
  // "suggested" word-chip, so the ordering is explained, not mysterious.
  const suggestedSet = $derived(
    new Set((view?.suggested ?? []).map((h) => h.locId)),
  );
  const unloadedOrdered = $derived.by(() => {
    const list = view?.unloadedNearby ?? [];
    const rank = new Map(
      (view?.suggested ?? []).map((h, i) => [h.locId, i]),
    );
    return [...list].sort(
      (a, b) =>
        (rank.get(a.locId) ?? Infinity) - (rank.get(b.locId) ?? Infinity),
    );
  });
  // Manage-panel name filter. While a search is active the preview cap is
  // off — hiding matches behind "Show all" would be a hidden reduction.
  let pickSearch = $state("");
  const pickQuery = $derived(pickSearch.trim().toLowerCase());
  const unloadedFiltered = $derived(
    pickQuery
      ? unloadedOrdered.filter((h) =>
          h.locName.toLowerCase().includes(pickQuery),
        )
      : unloadedOrdered,
  );
  const unloadedShown = $derived(
    showAllUnloaded || pickQuery
      ? unloadedFiltered
      : unloadedFiltered.slice(0, UNLOADED_PREVIEW),
  );
  // Loc codes an ACTIVE job already covers: their rows show "Queued…" instead
  // of a live Load button, so a covered row can't enqueue a second job
  // (CODEX1 re-review #5 — dedup keys hash the whole set, so a singleton
  // enqueue would NOT dedup against a multi-loc job containing it).
  const coveredLocs = $derived(
    new Set(jobsPoll.active.flatMap((j) => j.locCodes ?? [])),
  );
  const frequencyJobTypes = new Set([
    "load_hotspots",
    "load_region",
    "analyze_counties",
    "refresh_loc",
    "retry_loc",
  ]);
  const relevantForecastLocs = $derived(
    new Set([
      ...(view?.analyzed ?? []).map((h) => h.locId),
      ...(view?.unloadedNearby ?? []).map((h) => h.locId),
    ]),
  );
  const forecastJobs = $derived(
    jobsPoll.active.filter(
      (j) =>
        frequencyJobTypes.has(j.type) &&
        (j.locCodes ?? []).some((code) => relevantForecastLocs.has(code)),
    ),
  );
  const otherJobs = $derived(
    jobsPoll.active.filter((j) => !forecastJobs.some((local) => local.id === j.id)),
  );

  // Outdated loaded hotspots join the pick panel as a refresh group — the
  // action validates every id against the official in-range list, and
  // ensureFrequencies refreshes non-current rows naturally (td-17d291).
  const outdatedRows = $derived(
    view ? view.analyzed.filter((h) => !h.current) : [],
  );
  const outdatedShown = $derived(
    pickQuery
      ? outdatedRows.filter((h) => h.locName.toLowerCase().includes(pickQuery))
      : outdatedRows,
  );
  // Loadable = everything the panel shows; actionable = what a click could
  // actually queue RIGHT NOW (job-covered rows subtracted — CODEX1 Phase-2
  // #2: the CTA must never advertise N with zero selectable targets).
  const loadableCount = $derived(
    (view?.unloadedNearby.length ?? 0) + outdatedRows.length,
  );
  const actionableUnloaded = $derived(
    (view?.unloadedNearby ?? []).filter((h) => !coveredLocs.has(h.locId))
      .length,
  );
  const actionableOutdated = $derived(
    outdatedRows.filter((h) => !coveredLocs.has(h.locId)).length,
  );
  const actionableCount = $derived(actionableUnloaded + actionableOutdated);
  const queuedHereCount = $derived(loadableCount - actionableCount);
  // Composed orthogonally so EVERY mixture states its queued remainder
  // (CODEX1 Phase-2 re-review #2 — a branch-per-combination dropped it).
  const ctaSubText = $derived.by(() => {
    const parts: string[] = [];
    if (actionableUnloaded > 0 && actionableOutdated > 0) {
      parts.push(
        `${actionableUnloaded} unloaded`,
        `${actionableOutdated} outdated`,
      );
    } else if (actionableOutdated > 0) {
      parts.push("refresh outdated");
    }
    if (queuedHereCount > 0) parts.push(`${queuedHereCount} already queued`);
    return parts.join(" · ");
  });

  // The manage panel expands INLINE directly below the coverage pill (GROK
  // Phase-2 pin: no modal, no scroll-to-bottom-details dance — the old
  // double-rAF Safari scroll hack dies with the bottom panel). Collapses on
  // second tap and after a successful bulk queue.
  let manageOpen = $state(false);
  // Every loc a bulk "Load all remaining" tap can queue right now.
  const actionableIds = $derived([
    ...(view?.unloadedNearby ?? []).map((h) => h.locId),
    ...outdatedRows.map((h) => h.locId),
  ].filter((id) => !coveredLocs.has(id)));

  // Multi-select loading (td-8a6f97): checkbox selection is client state;
  // the fetching itself is a background-worker JOB — the action enqueues and
  // returns immediately, so the load survives navigation, reload, tab-close,
  // and Safari tab freezes (td-ca32f0). Progress arrives via jobsPoll.
  let selectedLocs = $state<string[]>([]);

  // Any action that returns {queued} gets tracked so the job shows up in the
  // banner within one poll tick. Duplicate tracks are harmless.
  $effect(() => {
    const q = form && "queued" in form ? form.queued : null;
    if (q) jobsPoll.track(q.jobId);
  });

  // Freshly-loaded rows leave the pickable pool on re-render, and covered
  // rows are already being fetched by a job — prune both from the selection
  // so counts stay honest. Pickable = unloaded in range ∪ outdated loaded.
  $effect(() => {
    const available = new Set([
      ...(view?.unloadedNearby ?? []).map((h) => h.locId),
      ...outdatedRows.map((h) => h.locId),
    ]);
    if (
      selectedLocs.some((id) => !available.has(id) || coveredLocs.has(id))
    ) {
      selectedLocs = selectedLocs.filter(
        (id) => available.has(id) && !coveredLocs.has(id),
      );
    }
  });

  function selectAllShown() {
    // "Shown" = what the panel currently displays, filter included.
    selectedLocs = [
      ...new Set([
        ...selectedLocs,
        ...unloadedShown.map((h) => h.locId).filter((id) => !coveredLocs.has(id)),
        ...outdatedShown.map((h) => h.locId).filter((id) => !coveredLocs.has(id)),
      ]),
    ];
  }

  const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  // `analyzed` is now every loaded hotspot in range — all rows have data.
  const covered = $derived(view ? view.analyzed.length : 0);
  // td-aae2f6: every card folds; "On this page" lists the ones showing, in
  // page order, with the same conditions as the markup below.
  const speciesHeading = $derived(
    view
      ? `${FORECAST_LIST_NOUN[shownList].charAt(0).toUpperCase()}${FORECAST_LIST_NOUN[shownList].slice(1)} in ${MONTH_NAMES[view.month - 1]}`
      : "",
  );
  const onPageSections = $derived.by<OnPageSection[]>(() => {
    const out: OnPageSection[] = [{ id: "forecast-search", label: "Place and month" }];
    if (view && data.location) {
      out.push({ id: "forecast-results", label: "Overview" });
      if (covered > 0 && view.year.some((m) => m.likely + m.possible + m.longshot > 0))
        out.push({ id: "best-month", label: "Best month" });
      if (covered > 0) out.push({ id: "forecast-species", label: "Species" });
      if (countyNeeds.length > 0 && view.regionName) out.push({ id: "best-counties", label: "Best counties" });
      out.push({ id: "hotspots-in-use", label: "Hotspots in use" });
    }
    if (data.location) {
      const ext = [
        ...data.externalNear.map((c) => c.source),
        ...externalUnloaded.filter((u) => !data.externalNear.some((c) => c.source.id === u.source.id)).map((u) => u.source),
      ];
      for (const src of ext) out.push({ id: `ext-near-${src.id}`, label: src.name });
    }
    return out;
  });
  const wellSampled = $derived(
    view ? view.species.filter((s) => !s.lowSample) : [],
  );
  const likely = $derived(wellSampled.filter((s) => s.areaFreq >= 0.2));
  const possible = $derived(
    wellSampled.filter((s) => s.areaFreq >= 0.05 && s.areaFreq < 0.2),
  );
  const longshots = $derived(
    wellSampled.filter((s) => s.areaFreq > 0 && s.areaFreq < 0.05),
  );
  const lowSampled = $derived(
    view ? view.species.filter((s) => s.lowSample) : [],
  );
  const richest = $derived.by(() => {
    const year = view?.year ?? [];
    let best = year[0] ?? null;
    for (const m of year) {
      if (!best || m.likely > best.likely || (m.likely === best.likely && m.possible > best.possible)) {
        best = m;
      }
    }
    return best && best.likely + best.possible > 0 ? best : null;
  });
  const hotspotPoints = $derived.by((): ObsPoint[] => {
    if (!view) return [];
    // Green pins: loaded hotspots feeding the numbers. Gray pins: the
    // nearest unloaded candidates, so the pick list has a map to point at.
    return [
      ...view.analyzed.map((h) => ({
        lat: h.lat,
        lng: h.lng,
        title: h.locName,
        sub: h.fetchedAt ? `data from ${fmtDate(h.fetchedAt)}` : "loaded",
        kind: "need" as const,
      })),
      ...view.unloadedNearby.slice(0, 25).map((h) => ({
        lat: h.lat,
        lng: h.lng,
        title: h.locName,
        sub: "no data loaded yet",
        kind: "pending" as const,
      })),
    ];
  });

  function speciesWhereHref(code: string): string | null {
    if (!view?.regionCode) return null;
    const p = new URLSearchParams();
    p.set("species", code);
    p.set("region", view.regionCode);
    p.set("month", String(data.month));
    return `/forecast/species?${p.toString()}`;
  }

  function addToTripHref(h: { lat: number; lng: number; locName: string }) {
    const p = new URLSearchParams();
    p.set("place", h.locName);
    p.set("lat", h.lat.toFixed(5));
    p.set("lng", h.lng.toFixed(5));
    return `/trips/plan?${p.toString()}`;
  }

  function pct(freq: number): string {
    if (freq === 0) return "0%";
    if (freq < 0.01) return "<1%";
    return `${Math.round(freq * 100)}%`;
  }

  function fmtDate(iso: string): string {
    return new Date(iso).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  function fmtTime(iso: string): string {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  // Terminal failures worth flagging here: jobs that FAILED within the last
  // 15 minutes. Older history (and successes) lives in /forecast/data.
  const recentlyFailedJobs = $derived(
    jobsPoll.recent.filter(
      (j) =>
        j.status === "failed" &&
        j.finishedAt != null &&
        Date.now() - new Date(j.finishedAt).getTime() < 15 * 60 * 1000,
    ),
  );
</script>

<svelte:head>
  <title>Forecast · Birds</title>
</svelte:head>

<div class="page">
  <PathNavigation accountId={data.user?.id} label={data.location?.label ?? "Forecast"} href={page.url.pathname + page.url.search + page.url.hash} fallbackHref={data.returnLink.href} fallbackLabel={data.returnLink.label} hasExplicitSource={data.returnLink.href !== "/"} />
  <h1>Forecast</h1>
  <ForecastTabs
    mode="area"
    params={page.url.search.slice(1)}
    month={data.month}
  />
  <p class="intro">
    Which species are likely near a place in a given month (all of them, the
    ones you still need, or ones you've seen), from prior years' eBird
    checklist frequencies.
    <a href="/forecast/data">Hotspots &amp; data</a> shows what's loaded.
  </p>
  <OnThisPage sections={onPageSections} />

  <details class="card section-fold" id="forecast-search" open>
    <summary><h2>Place and month</h2></summary>
    <form method="GET" class="filters">
      {#if data.returnLink.href !== "/"}<input type="hidden" name="returnTo" value={data.returnLink.href} />{/if}
      {#if returnLabel}<input type="hidden" name="returnLabel" value={returnLabel} />{/if}
      {#if data.chooseLocation}<input type="hidden" name="chooseLocation" value="1" />{/if}
      {#if data.list !== "need"}<input type="hidden" name="list" value={data.list} />{/if}
      {#if data.originKind === "pin" && data.location}
        <input type="hidden" name="lat" value={data.location.lat.toFixed(5)} />
        <input type="hidden" name="lng" value={data.location.lng.toFixed(5)} />
        <input type="hidden" name="loc" value={data.location.label} />
      {/if}
      <div class="row">
        <label for="place">Near</label>
        <div class="nearrow">
          <input
            id="place"
            name="place"
            type="search"
            placeholder={nearPlaceholder}
            value={data.placeQuery}
          />
          <button
            bind:this={pickOnMapButton}
            type="button"
            class="secondary"
            aria-expanded={showPicker}
            aria-controls={pickerId}
            onclick={openPicker}
          >
            📍 Pick on map
          </button>
        </div>
      </div>
      <div class="row">
        <label for="dist">Within</label>
        <select id="dist" name="dist">
          {#each data.radiusOptionsKm as km (km)}
            <option value={km} selected={km === data.dist}
              >{formatDistance(km, "mi")}</option
            >
          {/each}
        </select>
      </div>
      <!-- Implicit submission (Enter in the search box) "clicks" the FIRST
           submit button, which would otherwise be MonthPicker's January.
           This visually-hidden default button carries the current month. -->
      <button
        type="submit"
        name="month"
        value={data.month}
        class="default-submit"
        tabindex="-1"
        aria-hidden="true"></button>
      <div class="row month-row">
        <span class="label">Month</span>
        <MonthPicker value={data.month} />
      </div>
      <div class="row">
        <button type="submit" name="month" value={data.month}>Update</button>
      </div>
    </form>
    {#if showPicker}
      <section id={pickerId} class="picker-wrap" aria-labelledby="forecast-location-picker-heading">
        <h2 bind:this={pickerHeading} id="forecast-location-picker-heading" tabindex="-1">
          Choose a forecast location
        </h2>
        <MapPicker
          bind:selected={picked}
          initialLat={data.location?.lat ?? null}
          initialLng={data.location?.lng ?? null}
        />
        <div class="picker-actions">
          <button type="button" onclick={usePicked} disabled={!picked}>
            {picked ? `Forecast near ${picked.label}` : "Tap the map to drop a pin"}
          </button>
          <button
            type="button"
            class="secondary"
            onclick={dismissPicker}>Cancel</button
          >
        </div>
      </section>
    {/if}
    {#if data.error}
      <p class="error">{data.error}</p>
    {/if}
    {#if analysisError}
      <p class="error">{analysisError}</p>
    {/if}
    {#if data.needsLocation}
      <p class="notice">
        {#if data.chooseLocation}Choose a location for this forecast. Search a place or drop a pin; saved Home is not used automatically.{:else}Search a place above, or set a home location in
        <a href="/settings">Settings</a>.{/if}
      </p>
    {:else if !data.hasApiKey}
      <p class="notice">
        Hotspot lookup needs an eBird API key — add one in
        <a href="/settings">Settings</a>.
      </p>
    {/if}
  </details>

  {#if analysisPending}
    <!-- Streamed (Gaylon 2026-08-31): a full document load has no client-side
         navigation for the nav bar to hook, so reserved space IS the loading
         indicator here. Sized to the settled results section. -->
    <section class="card">
      <Skeleton minHeight="420px" label="Analyzing nearby hotspots…" />
    </section>
  {/if}
  {#if view && data.location}
    {@const v = view}
    <details class="card section-fold" id="forecast-results" open>
      <summary><h2>
        {MONTH_NAMES[v.month - 1]} near {data.location.label}
      </h2></summary>
      <!-- td-a8ebec: plain links like Home's list pills (a real URL each, so
           they can be shared or opened in a new tab; the results themselves
           are streamed and need JavaScript). The loader reads `list`, so a
           switch re-reads the stored data; the previous results stay until
           the new ones arrive. Counts are every species reported in the
           month's loaded data, and are left off when nothing is loaded. -->
      <nav class="list-scope" aria-label="Species reported this month: All, Need or Seen">
        {#each FORECAST_LISTS as l (l)}
          <a
            id={`forecast-list-${l}`}
            class:current={data.list === l}
            href={forecastListHref(page.url, l)}
            aria-current={data.list === l ? "true" : undefined}
            title={FORECAST_LIST_MEANING[l]}
            data-sveltekit-noscroll
            data-sveltekit-keepfocus
            ><span class="list-mark" aria-hidden="true"
              >{data.list === l ? "●" : "○"}</span
            >{FORECAST_LIST_LABEL[l]}{#if covered > 0}{" "}<span class="list-count"
                >{v.listCounts[l]}</span
              >{/if}</a
          >
        {/each}
      </nav>
      {#if listUpdating}
        <p class="muted updating" role="status">Updating…</p>
      {/if}
      <!-- Coverage pill (GROK Phase-2 pin): counts always visible, never
           truncated, max two wrapped lines at 320px; Manage is the ≥48px
           entry to the inline panel below. -->
      <div class="pill">
        <span class="pillrow">
          <span class="pillcounts">
            {v.analyzed.length} of {v.totalNearby} loaded
            {#if v.outdatedCount > 0}
              · <span class="stale">{v.outdatedCount} outdated</span>
            {/if}
            {#if v.hotspotListStale}
              · <span class="stale">list from cache</span>
            {/if}
          </span>
          {#if loadableCount > 0}
            <button
              type="button"
              class="manage"
              aria-expanded={manageOpen}
              aria-controls="managepanel"
              onclick={() => (manageOpen = !manageOpen)}
            >
              {manageOpen ? "Close" : "Manage"}
            </button>
          {/if}
        </span>
        <span class="pillmeta">
          {#if v.dataYears}{v.dataYears.begin}–{v.dataYears.end} ·
          {/if}<a href="/forecast/data">details</a>
        </span>
      </div>

      {#each externalPointers as x (x.id)}
        <!-- Never added into the eBird numbers (owner rule, td-eec7db). -->
        <p class="extpointer">
          <a href="#ext-near-{x.id}" onclick={(event) => { if (!shouldEnhanceSectionLink(event)) return; event.preventDefault(); void jumpToSection(`ext-near-${x.id}`); }}
            >{x.name}: {x.needs > 0
              ? `${x.needs} needed species reported within ${formatDistance(data.dist, "mi")}`
              : `${x.species} species reported within ${formatDistance(data.dist, "mi")}, none you need`} ↓</a
          >
        </p>
      {/each}

      {#if loadableCount > 0 && !data.isViewer}
        {#if !data.hasLogin}
          <p class="notice">
            Loading frequency data uses your eBird sign-in — add it in
            <a href="/settings">Settings</a>.
          </p>
        {:else if actionableCount > 0 && data.location}
          <!-- The one-tap common path (GROK pin): queues EVERY actionable
               row — no panel needed. Counts exclude job-covered rows. -->
          <form
            class="loadall"
            method="POST"
            action="?/loadData"
            use:enhance={() => {
              loading = true;
              return async ({ result, update }) => {
                loading = false;
                if (result.type === "success") {
                  manageOpen = false;
                  pickSearch = "";
                  selectedLocs = [];
                }
                await update();
              };
            }}
          >
            <input type="hidden" name="lat" value={data.location.lat} />
            <input type="hidden" name="lng" value={data.location.lng} />
            <input type="hidden" name="dist" value={data.dist} />
            <input type="hidden" name="origin" value={data.location.label} />
            {#each actionableIds as id (id)}
              <input type="hidden" name="loc" value={id} />
            {/each}
            <button type="submit" class="loadcta" disabled={loading}>
              {loading
                ? "Queuing…"
                : `Load all remaining (${actionableCount})`}
              {#if ctaSubText}
                <span class="ctasub">{ctaSubText}</span>
              {/if}
            </button>
            {#if actionableCount > UNLOADED_PREVIEW}
              <p class="loadnote">
                Queues all {actionableCount} sites in the background — this can
                take a while; progress shows below and survives leaving the
                page.
              </p>
            {/if}
          </form>
        {:else if actionableCount === 0}
          <p class="notice ok">
            All {queuedHereCount} remaining hotspot{queuedHereCount === 1
              ? " is"
              : "s are"} already queued — progress shows below and in
            <a href="/forecast/data">Hotspots &amp; data</a>.
          </p>
        {/if}
      {/if}

      {#if loadableCount > 0}
        <!-- The div stays in the DOM while closed (hidden) so the Manage
             button's aria-controls always resolves (GROK); contents only
             mount when open — no hidden 1000-row render. -->
        <div class="managepanel" id="managepanel" hidden={!manageOpen}>
          {#if manageOpen}
          <input
            class="picksearch"
            type="search"
            placeholder="Filter hotspots by name"
            aria-label="Filter hotspots by name"
            bind:value={pickSearch}
          />
          {#if !data.isViewer && data.hasLogin && data.location}
            <div class="bulkbar">
              <button type="button" class="rowload" onclick={selectAllShown}>
                Select all shown
              </button>
              {#if selectedLocs.length > 0}
                <button
                  type="button"
                  class="rowload"
                  onclick={() => (selectedLocs = [])}
                >
                  Clear ({selectedLocs.length})
                </button>
                <!-- One background job for the whole selection; enqueue
                     returns immediately and the load survives navigation. -->
                <form
                  method="POST"
                  action="?/loadData"
                  use:enhance={() => {
                    loading = true;
                    return async ({ result, update }) => {
                      loading = false;
                      if (result.type === "success") {
                        selectedLocs = [];
                        manageOpen = false;
                        pickSearch = "";
                      }
                      await update();
                    };
                  }}
                >
                  <input type="hidden" name="lat" value={data.location.lat} />
                  <input type="hidden" name="lng" value={data.location.lng} />
                  <input type="hidden" name="dist" value={data.dist} />
                  <input type="hidden" name="origin" value={data.location.label} />
                  {#each selectedLocs as id (id)}
                    <input type="hidden" name="loc" value={id} />
                  {/each}
                  <button type="submit" disabled={loading}>
                    Load selected ({selectedLocs.length})
                  </button>
                </form>
              {/if}
            </div>
          {/if}
          {#if pickQuery && outdatedShown.length === 0 && unloadedFiltered.length === 0}
            <p class="muted-inline">No hotspots match “{pickSearch.trim()}”.</p>
          {/if}
          {#if outdatedShown.length > 0}
            <h3 class="pickband">
              Outdated — refresh ({outdatedShown.length}{pickQuery
                ? ` of ${outdatedRows.length}`
                : ""})
            </h3>
            <ul class="picklist">
              {#each outdatedShown as h (h.locId)}
                <li>
                  <div class="sp">
                    {#if !data.isViewer && data.hasLogin}
                      <label class="pick">
                        <input
                          type="checkbox"
                          bind:group={selectedLocs}
                          value={h.locId}
                          disabled={coveredLocs.has(h.locId)}
                        />
                        <span class="name">{h.locName}</span>
                      </label>
                    {:else}
                      <span class="name">{h.locName}</span>
                    {/if}
                    <span class="meta">
                      {formatDistance(h.distanceKm, "mi")}
                      {#if h.fetchedAt}
                        · data from {fmtDate(h.fetchedAt)}
                      {/if}
                      · outdated{#if coveredLocs.has(h.locId)}
                        · <span class="queuedflag">queued</span>{/if}
                    </span>
                  </div>
                </li>
              {/each}
            </ul>
          {/if}
          {#if unloadedShown.length > 0}
            {#if outdatedShown.length > 0 || pickQuery}
              <h3 class="pickband">
                Not loaded yet ({pickQuery
                  ? `${unloadedFiltered.length} of ${v.unloadedNearby.length}`
                  : v.unloadedNearby.length})
              </h3>
            {/if}
            <ul class="picklist">
              {#each unloadedShown as h (h.locId)}
                <li>
                  <div class="sp">
                    {#if !data.isViewer && data.hasLogin}
                      <label class="pick">
                        <input
                          type="checkbox"
                          bind:group={selectedLocs}
                          value={h.locId}
                          disabled={coveredLocs.has(h.locId)}
                        />
                        <span class="name">{h.locName}</span>
                      </label>
                    {:else}
                      <span class="name">{h.locName}</span>
                    {/if}
                    <span class="meta">
                      {#if suggestedSet.has(h.locId)}<span class="sug"
                          >suggested</span
                        > · {/if}{formatDistance(h.distanceKm, "mi")}
                      {#if h.numSpeciesAllTime != null}
                        · {h.numSpeciesAllTime} species all-time
                      {/if}
                      {#if coveredLocs.has(h.locId)}
                        · <span class="queuedflag">queued</span>{/if}
                    </span>
                  </div>
                  <div class="actions">
                    {#if !data.isViewer && data.hasLogin && data.location}
                      <form
                        method="POST"
                        action="?/loadData"
                        use:enhance={() => {
                          loadingLoc = h.locId;
                          return async ({ update }) => {
                            loadingLoc = null;
                            await update();
                          };
                        }}
                      >
                        <input type="hidden" name="lat" value={data.location.lat} />
                        <input type="hidden" name="lng" value={data.location.lng} />
                        <input type="hidden" name="dist" value={data.dist} />
                        <input type="hidden" name="origin" value={data.location.label} />
                        <input type="hidden" name="loc" value={h.locId} />
                        <button
                          type="submit"
                          class="rowload"
                          disabled={loadingLoc !== null || coveredLocs.has(h.locId)}
                        >
                          {coveredLocs.has(h.locId)
                            ? "Queued…"
                            : loadingLoc === h.locId
                              ? "Queueing…"
                              : "Load"}
                        </button>
                      </form>
                    {/if}
                    <a
                      href="https://ebird.org/hotspot/{h.locId}"
                      target="_blank"
                      rel="noopener">eBird ↗</a
                    >
                  </div>
                </li>
              {/each}
            </ul>
            {#if !pickQuery && unloadedFiltered.length > UNLOADED_PREVIEW}
              <button
                type="button"
                class="rowload"
                onclick={() => (showAllUnloaded = !showAllUnloaded)}
              >
                {showAllUnloaded
                  ? "Show fewer"
                  : `Show all ${unloadedFiltered.length}`}
              </button>
            {/if}
          {/if}
          <!-- A long list scrolls the pill's Close off-screen — the bottom
               gets its own ≥48px Close (GROK Phase-3 note). -->
          <button
            type="button"
            class="rowload closebottom"
            onclick={() => (manageOpen = false)}
          >
            Close
          </button>
          {/if}
        </div>
      {/if}

      {#if v.analyzed.length > 0 && v.unloadedNearby.length > 0}
        <!-- Symmetric phrasing (GROK #2): partial coverage can under- OR
             over-state a species for the area, so state the fact, not one
             direction. -->
        <p class="partial">
          ⚠ Frequencies reflect only the {v.analyzed.length} loaded of
          {v.totalNearby} hotspots in range — unloaded sites aren't counted.
        </p>
      {/if}
      {#if v.analyzed.length === 0 && data.isViewer}
        <p class="notice">
          The account owner hasn't loaded forecast data for this area yet.
        </p>
      {/if}

      {#if form && "error" in form && form.error}
        <p class="error">{form.error}</p>
      {/if}
      {#if form?.queued}
        <p class="notice ok">
          {form.queued.deduped
            ? `Already loading — ${form.queued.label} is in the queue.`
            : `Queued: ${form.queued.label}.`}
          Progress shows below and in
          <a href="/forecast/data">Hotspots &amp; data</a>.
        </p>
      {/if}

      {#if forecastJobs.length > 0 || otherJobs.length > 0}
        <div class="jobsbanner">
          {#each forecastJobs as j (j.id)}
            {@const total = j.progress.unitsTotal ?? 0}
            {@const done = j.progress.unitsDone ?? 0}
            <div class="job">
              <span class="bulkstatus">
                {j.displayName} — {jobPresentationText(j.presentation, j.progress)}
              </span>
              {#if j.presentation?.state === "running" && total > 0}
                <ProgressBar value={done} max={total} />
              {/if}
            </div>
          {/each}
          {#if otherJobs.length > 0}
            <p class="muted">Other background work is listed in <a href="/forecast/data#background-work">Background work</a>.</p>
          {/if}
          {#if jobsPoll.isStale}
            <p class="muted">
              Connection to the app lost — loads continue on the server;
              progress will catch up when the connection returns.
            </p>
          {/if}
        </div>
      {/if}
      {#if recentlyFailedJobs.length > 0}
        <p class="error">
          {recentlyFailedJobs.length} recent load{recentlyFailedJobs.length === 1
            ? ""
            : "s"} failed — details and retry in
          <a href="/forecast/data">Hotspots &amp; data</a>.
        </p>
      {/if}

    </details>

      {#if covered > 0 && v.year.some((m) => m.likely + m.possible + m.longshot > 0)}
      <details class="card section-fold" id="best-month" open>
        <summary><h2>Best month {FORECAST_LIST_FOR[shownList]} here</h2></summary>
        <form method="GET" class="yearform">
          {#if data.originKind === "pin" && data.location}
            <input type="hidden" name="lat" value={data.location.lat.toFixed(5)} />
            <input type="hidden" name="lng" value={data.location.lng.toFixed(5)} />
            <input type="hidden" name="loc" value={data.location.label} />
          {:else if data.placeQuery}
            <input type="hidden" name="place" value={data.placeQuery} />
          {/if}
          <input type="hidden" name="dist" value={data.dist} />
          {#if data.list !== "need"}<input type="hidden" name="list" value={data.list} />{/if}
          {#if richest}
            <p class="yearlead">
              {MONTH_NAMES[richest.month - 1]} is richest —
              {richest.likely} likely
              {#if richest.possible > 0}
                · {richest.possible} possible
              {/if}
              {#if richest.month !== v.month}
                <span class="yearhint"
                  >(you’re looking at {MONTH_NAMES[v.month - 1]})</span
                >
              {/if}
            </p>
          {/if}
          <!-- td-a8ebec follow-up: say what the box's number adds up (owner:
               "possible" read as unclear until explained). -->
          <p class="yearkey">
            Each month's number is its likely species (on
            <span class="nowrap">20% or more</span> of checklists) plus possible
            ones <span class="nowrap">(5–19%)</span>. Long shots are not counted.
          </p>
          <div class="yeargrid" role="group" aria-label={`Likely and possible ${FORECAST_LIST_NOUN[shownList]} by month`}>
            {#each v.year as m (m.month)}
              {@const score = m.likely + m.possible}
              <button
                type="submit"
                name="month"
                value={m.month}
                class:active={m.month === v.month}
                class:peak={richest && m.month === richest.month}
              >
                <span class="ym">{MONTH_NAMES[m.month - 1].slice(0, 3)}</span>
                <span class="ys">{score}</span>
                {#if score > 0}
                  <span class="yl">{m.likely} likely</span>
                  <span class="yl">{m.possible} possible</span>
                {:else}
                  <span class="yl">—</span>
                {/if}
              </button>
            {/each}
          </div>
        </form>
      </details>
      {/if}

      {#if covered > 0}
      <details class="card section-fold" id="forecast-species" open>
        <summary><h2>{speciesHeading}</h2></summary>
        {#if v.species.length === 0}
          <p>
            {#if shownList === "need"}
              No needed species in the loaded data for
              {MONTH_NAMES[v.month - 1]} — nice life list!
            {:else if shownList === "seen"}
              None of the species you've seen are in the loaded data for
              {MONTH_NAMES[v.month - 1]}.
            {:else}
              No species in the loaded data for {MONTH_NAMES[v.month - 1]}.
            {/if}
          </p>
        {:else}
          <p class="summary">
            <strong>{likely.length}</strong> likely
            {#if possible.length > 0}
              · {possible.length} possible
            {/if}
            {FORECAST_LIST_NOUN[shownList]} in {MONTH_NAMES[v.month - 1]}
            {#if longshots.length + lowSampled.length > 0}
              <span class="muted">
                · {longshots.length + lowSampled.length} long shots below</span
              >
            {/if}
          </p>
          {#snippet speciesList(items: typeof wellSampled)}
            <ol class="needs">
              {#each items as s (s.code)}
                {@const where = speciesWhereHref(s.code)}
                <li>
                  <div class="sp">
                    <span class="namecell"
                      ><a href={speciesHref(s.code)} class="name">{s.comName}</a
                      >{#if shownList === "all" && s.seen}<Badge kind="seen" label="Seen" />{/if}</span
                    >
                    <span class="freq"
                      >{pct(s.areaFreq)} of checklists (n={s.areaN.toLocaleString()})</span
                    >
                  </div>
                  {#if s.topHotspots.length > 0}
                    <div class="best">
                      {#if s.concentration === "local" && s.localClaim && s.topHotspots[0]}
                        mostly at {s.topHotspots[0].locName} ({pct(s.topHotspots[0].freq)}{s.topHotspots[0].lowSample ? " †" : ""})
                      {:else if s.concentration === "widespread"}
                        widespread
                        {#each s.topHotspots as h, i (h.locId)}{i > 0 ? " · " : " — "}{h.locName} ({pct(h.freq)}{h.lowSample ? " †" : ""}){/each}
                      {:else}
                        best: {#each s.topHotspots as h, i (h.locId)}{i > 0
                            ? " · "
                            : ""}{h.locName} ({pct(h.freq)}{h.lowSample
                            ? " †"
                            : ""}){/each}
                      {/if}
                    </div>
                  {/if}
                  {#if where}
                    <div class="actions">
                      <a href={where}
                        >Where in {v.regionName ?? "this state"}</a
                      >
                    </div>
                  {/if}
                </li>
              {/each}
            </ol>
          {/snippet}
          {#if likely.length > 0}
            <h3 class="band">Likely — on at least 20% of checklists</h3>
            {@render speciesList(likely)}
          {/if}
          {#if possible.length > 0}
            <h3 class="band">Possible — 5–19% of checklists</h3>
            {@render speciesList(possible)}
          {/if}
          {#if longshots.length > 0}
            <details class="lown">
              <summary>
                {longshots.length} long shot{longshots.length === 1 ? "" : "s"}
                (under 5% of checklists)
              </summary>
              {@render speciesList(longshots)}
            </details>
          {/if}
          {#if lowSampled.length > 0}
            <details class="lown">
              <summary>
                {lowSampled.length} more with small samples (fewer than 40
                checklists)
              </summary>
              {@render speciesList(lowSampled)}
            </details>
          {/if}
        {/if}
      </details>
      {/if}

      {#if countyNeeds.length > 0 && v.regionName}
        <details class="card section-fold" id="best-counties" open>
          <summary><h2>
            Best counties in {v.regionName} {FORECAST_LIST_FOR[shownList]} —
            {MONTH_NAMES[v.month - 1]}
          </h2></summary>
          <p class="muted">
            From statewide county data already loaded. Ranked by how many of
            {shownList === "need" ? "your needs" : shownList === "seen" ? "the species you've seen" : "all species"}
            are likely there.
          </p>
          <ol class="needs">
            {#each countyNeeds.slice(0, 10) as c (c.code)}
              <li>
                <div class="sp">
                  <span>
                    <span class="name">{c.name}</span>
                    {#if c.seat}
                      <span class="seat">· {c.seat}</span>
                    {/if}
                    <a
                      class="seatmap"
                      href={mapsPlaceUrl({ name: c.mapQuery })}
                      target="_blank"
                      rel="noopener"
                      title="Show {c.name} on Google Maps">📍 Map</a
                    >
                  </span>
                  <span class="freq"
                    >{c.likely} likely{#if c.possible > 0}&nbsp;· {c.possible} possible{/if}</span
                  >
                </div>
              </li>
            {/each}
          </ol>
        </details>
      {/if}

      <details class="card section-fold" id="hotspots-in-use" open>
      <summary><h2>Loaded hotspots in use ({v.analyzed.length})</h2></summary>
      <details class="analyzed">
        <summary>Show the list</summary>
        <ul>
          {#each v.analyzed as h (h.locId)}
            <li>
              <div class="sp">
                <!-- Name → internal hotspot page (Phase 1); eBird ↗ sibling stays. -->
                <a class="name" href={`/hotspots/${h.locId}?returnTo=${encodeURIComponent(returnTo)}`}
                  >{h.locName}</a
                >
                <span class="meta">
                  {formatDistance(h.distanceKm, "mi")} ·
                  {h.fetchedAt ? `data from ${fmtDate(h.fetchedAt)}` : ""}
                  {#if !h.current}· outdated{/if}
                </span>
              </div>
              <div class="actions">
                <MapLink lat={h.lat} lng={h.lng} name={h.locName} />
                <a
                  href="https://ebird.org/hotspot/{h.locId}"
                  target="_blank"
                  rel="noopener">eBird ↗</a
                >
                <a href={addToTripHref(h)}>Add to trip</a>
              </div>
            </li>
          {/each}
        </ul>
      </details>

      {#if hotspotPoints.length > 0}
        <div class="map">
          <ObsMap
            points={hotspotPoints}
            center={data.location
              ? { lat: data.location.lat, lng: data.location.lng }
              : null}
          />
        </div>
      {/if}
      </details>
  {/if}

  {#if data.location && (data.externalNear.length > 0 || externalUnloaded.length > 0)}
    <ExternalNearCard
      cards={data.externalNear}
      unloaded={externalUnloaded}
      placeLabel={data.location.label}
      radiusKm={data.dist}
      month={data.month}
      canLoad={!data.isViewer}
      {speciesHref}
      result={form}
    />
  {/if}

  <p class="attribution">
    Data from
    <a href="https://ebird.org" target="_blank" rel="noopener">eBird.org</a>
  </p>
</div>

<style>
  .extpointer {
    margin: 6px 0 0;
    font-size: 0.92rem;
  }
  .extpointer a {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
  }
  .page {
    max-width: 760px;
    margin: 0 auto;
    padding: 16px;
  }
  h1 {
    font-size: 1.35rem;
    margin: 0 0 4px;
  }
  .intro {
    color: var(--muted);
    margin: 0 0 16px;
    font-size: 0.92rem;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 16px;
    margin-bottom: 16px;
  }
  h2 {
    font-size: 1.1rem;
    margin: 0 0 6px;
  }
  .filters .row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 12px;
  }
  label,
  .label {
    font-weight: 600;
    font-size: 0.88rem;
  }
  input[type="search"],
  select {
    font-size: 16px;
  }
  button {
    min-height: 48px;
    padding: 10px 18px;
    font-size: 1rem;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .bulkbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin: 8px 0;
  }
  .loadcta {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    width: 100%;
    min-height: 56px;
    padding: 12px 20px;
    margin: 10px 0;
    font-size: 1.05rem;
    font-weight: 700;
    border: none;
    border-radius: 10px;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
  }
  .loadcta .ctasub {
    font-size: 0.8rem;
    font-weight: 600;
    /* Full opacity: 0.9 blended the white to ~7.0:1 on the accent — right on
       the AAA line (GROK). Solid white is 8.3:1. */
  }
  .pickband {
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.03em;
    margin: 12px 0 4px;
  }
  .muted-inline {
    color: var(--muted);
    font-weight: 400;
    font-size: 0.85rem;
  }
  .queuedflag {
    color: var(--accent);
    font-weight: 600;
  }
  .seat {
    color: var(--muted);
    font-size: 0.88rem;
    font-weight: 400;
  }
  .seatmap {
    color: var(--link);
    text-decoration: none;
    font-size: 0.85rem;
    font-weight: 600;
    white-space: nowrap;
    padding: 0 6px;
    min-height: 48px;
    display: inline-flex;
    align-items: center;
    vertical-align: middle;
  }
  .seatmap:hover {
    text-decoration: underline;
  }
  .pick {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    min-height: 48px;
  }
  .pick input[type="checkbox"] {
    width: 22px;
    height: 22px;
    accent-color: var(--accent);
  }
  .bulkstatus {
    color: var(--accent);
    font-weight: 600;
    font-size: 0.9rem;
  }
  .jobsbanner {
    margin: 8px 0;
    padding: 8px 12px;
    background: var(--accent-soft);
    border-radius: 8px;
  }
  .jobsbanner .job {
    margin: 4px 0;
  }
  .jobsbanner .muted {
    color: var(--muted);
    font-size: 0.85rem;
    margin: 4px 0 0;
  }
  .partial {
    background: var(--need-bg);
    color: var(--need-text);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 0.88rem;
    margin: 10px 0 0;
  }
  .closebottom {
    width: 100%;
    margin-top: 8px;
  }
  button.rowload {
    min-height: 48px;
    padding: 6px 16px;
    font-size: 0.88rem;
    background: var(--card);
    color: var(--accent);
    border: 1px solid var(--accent);
  }
  .default-submit {
    position: absolute;
    width: 1px;
    height: 1px;
    min-height: 0;
    padding: 0;
    border: 0;
    clip: rect(0 0 0 0);
    overflow: hidden;
  }
  .nearrow {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .nearrow input {
    flex: 1;
    min-width: 200px;
  }
  button.secondary {
    background: var(--card);
    color: var(--accent);
    border: 1px solid var(--accent);
  }
  .picker-wrap {
    margin-top: 12px;
  }
  .picker-wrap h2 {
    margin: 0 0 10px;
    font-size: 1.05rem;
    /* The heading is the programmatic scroll target, so it—not its parent—
       owns the fixed-navigation clearance. */
    scroll-margin-top: calc(var(--nav-h) + 16px);
  }
  .picker-actions {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 10px;
  }
  .pill {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 12px;
    margin: 6px 0 10px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    font-size: 0.9rem;
  }
  /* Counts + Manage share the first (wrapping) row; years/details sit on
     their own muted line so Manage never sinks below line two at 320px
     with production-sized counts (GROK Phase-2 SHOULD). */
  .pillrow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
  }
  .pillcounts {
    font-weight: 700;
  }
  .loadnote {
    color: var(--muted);
    font-size: 0.85rem;
    margin: 6px 0 0;
  }
  .pillmeta {
    color: var(--muted);
  }
  .pillmeta a {
    color: var(--muted);
  }
  .pillrow .manage {
    margin-left: auto;
    min-height: 48px;
    padding: 6px 18px;
    font-size: 0.88rem;
    font-weight: 700;
    background: var(--card);
    color: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 8px;
  }
  .managepanel {
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 12px;
    margin: 0 0 10px;
  }
  .picksearch {
    width: 100%;
    min-height: 48px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 0.95rem;
    background: var(--bg);
    color: var(--text);
  }
  .picklist {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .picklist li {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    min-height: 48px;
    padding: 2px 0;
  }
  .picklist li + li {
    border-top: 1px solid var(--border);
  }
  .picklist .sp {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .picklist .meta {
    color: var(--muted);
    font-size: 0.82rem;
  }
  .picklist .actions {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  .picklist .actions a {
    min-height: 48px;
    display: inline-flex;
    align-items: center;
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--accent);
    text-decoration: none;
  }
  .sug {
    color: var(--accent);
    font-weight: 700;
  }
  .loadall {
    margin: 0 0 10px;
  }
  .loadall .loadcta {
    margin: 0;
  }
  .stale {
    color: var(--need-text);
  }
  .summary {
    margin: 0 0 8px;
  }
  .muted {
    color: var(--muted);
  }
  .yearform {
    margin: 0;
  }
  .yearlead {
    margin: 0 0 8px;
    font-size: 0.95rem;
  }
  .yearhint {
    color: var(--muted);
    font-size: 0.88rem;
  }
  .yeargrid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
  }
  .yeargrid button {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    min-height: 64px;
    padding: 6px 2px;
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--border);
  }
  .yeargrid button:hover {
    background: var(--bg);
  }
  .yeargrid button.active {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .yeargrid button.peak .ys {
    color: var(--accent);
  }
  .yeargrid .ym {
    font-size: 0.78rem;
    font-weight: 600;
  }
  .yeargrid .ys {
    font-size: 1.1rem;
    font-weight: 700;
    line-height: 1.1;
  }
  .yeargrid .yl {
    font-size: 0.68rem;
    color: var(--muted);
    line-height: 1.25;
  }
  .nowrap {
    white-space: nowrap;
  }
  .yearkey {
    margin: 0 0 8px;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .band {
    font-size: 0.92rem;
    margin: 16px 0 6px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin-top: 4px;
    font-size: 0.85rem;
    align-items: center;
  }
  .actions a {
    min-height: 48px;
    min-width: 48px;
    display: inline-flex;
    align-items: center;
  }
  .map {
    margin-top: 14px;
  }
  .needs {
    margin: 0;
    padding-left: 1.4em;
  }
  .needs li {
    padding: 8px 0;
    border-bottom: 1px solid var(--border);
  }
  .needs li:last-child {
    border-bottom: none;
  }
  .sp {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    align-items: baseline;
  }
  .name {
    font-weight: 600;
    min-height: 48px;
    display: inline-flex;
    align-items: center;
  }
  .namecell {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  /* td-a8ebec: the same All / Need / Seen pills as Home's list. */
  .list-scope {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 0 0 12px;
  }
  .list-scope a {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 48px;
    padding: 8px 18px;
    border: 1px solid var(--border);
    border-radius: 24px;
    background: var(--bg);
    color: var(--text);
    font-weight: 600;
    text-decoration: none;
  }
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
  .updating {
    margin: 0 0 8px;
  }
  .freq {
    color: var(--muted);
    font-size: 0.85rem;
  }
  .best {
    color: var(--muted);
    font-size: 0.82rem;
    margin-top: 2px;
  }
  .lown,
  .analyzed {
    margin-top: 14px;
  }
  .lown > summary,
  .analyzed > summary {
    cursor: pointer;
    color: var(--accent);
    font-size: 0.9rem;
    min-height: 48px;
    display: flex;
    align-items: center;
  }
  .analyzed ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
  }
  .analyzed li {
    padding: 6px 0;
    border-bottom: 1px solid var(--border);
    font-size: 0.9rem;
  }
  .analyzed li:last-child {
    border-bottom: none;
  }
  .meta {
    color: var(--muted);
    font-size: 0.82rem;
    margin-left: 6px;
  }
  .error {
    color: var(--danger);
    font-weight: 600;
    margin: 10px 0 0;
  }
  .notice {
    color: var(--muted);
    margin: 10px 0 0;
  }
  .notice.ok {
    color: var(--accent);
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
  @media (min-width: 640px) {
    .page {
      padding: 24px;
    }
    h1 {
      font-size: 1.6rem;
    }
    .filters {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 12px;
      align-items: end;
    }
    .filters .row {
      margin-bottom: 0;
    }
    .month-row {
      grid-column: 1 / -1;
    }
  }
  /* Two rows of six on wide screens: twelve boxes in a row are too narrow
     for the "N likely / N possible" labels and ran past the card. */
  @media (min-width: 1024px) {
    .yeargrid {
      grid-template-columns: repeat(6, 1fr);
    }
  }
</style>
