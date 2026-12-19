<script lang="ts">
  import ExternalSpeciesSummary from "$lib/components/external/ExternalSpeciesSummary.svelte";
  import { decodeRibbonGrid } from "$lib/ribbon-payload";
  import { taxonomyHref } from "$lib/taxonomy";
  import SpecialInterestToggle from "$components/SpecialInterestToggle.svelte";
  import SpeciesViewed from "$components/SpeciesViewed.svelte";
  import Badge from "$components/Badge.svelte";
  import DistanceUnitToggle from "$components/DistanceUnitToggle.svelte";
  import FrequencyChart from "$components/FrequencyChart.svelte";
  import MigrationRibbon, {
    type RibbonRegionRowClient,
  } from "$components/MigrationRibbon.svelte";
  import { formatMonthWindow } from "$lib/forecast-calendar";
  import MapLink from "$components/MapLink.svelte";
  import RecordedSightingRow from "$components/RecordedSightingRow.svelte";
  import { formatDistance, milesToKm, type DistanceUnit } from "$lib/geo";
  import {
    alertLinesCloserThan,
    alertLinesNearHome,
    alertReportKey,
    formatAlertObsDt,
    omittedAlertReports,
    relativeAge,
    type StoredAlertReport,
  } from "$lib/alert-evidence";
  import { isHotspotLocId } from "$lib/loc-id";
  import { navigating, page } from "$app/state";
  import { similarScopeHref } from "$lib/species-context";
  import { ebirdMapHref } from "$lib/ebird-map";
  import { windowPhrase } from "$lib/time-windows";
  import { enhance } from "$app/forms";
  import { replaceState } from "$app/navigation";
  import { jobsPoll } from "$lib/job-poll.svelte";
  import { tick } from "svelte";
  import { browser } from "$app/environment";
  import { sectionBlocks } from "$lib/wiki-render";
  import { groupTags, dimensionLabel, tagLabel } from "$lib/species-tags";
  import { allAboutBirdsUrl, birdsOfTheWorldUrl } from "$lib/species-links";
  import { formatFeet, tideWord, TIDE_ATTRIBUTION_URL } from "$lib/tide-format";
  import type { TideResult } from "$lib/tide-format";
  import Skeleton from "$components/Skeleton.svelte";
  import SpeciesMediaCard from "$components/SpeciesMediaCard.svelte";
  import SimilarSpeciesCard from "$components/SimilarSpeciesCard.svelte";
  import PartTermText from "$components/PartTermText.svelte";
  import { diagramForFamily, linkPartTerms } from "$lib/bird-parts/terms";
  import type { ActionData, PageData } from "./$types";
  import { observationIdentity } from "$lib/observation-evidence";
  import PathNavigation from "$components/PathNavigation.svelte";
  import { canonicalHref, withReturnTo, type NavigationUiState } from "$lib/navigation-context";
  import { navigationAction } from "$lib/navigation-context.svelte";
  import { sectionHref, shouldEnhanceSectionLink } from "$lib/section-navigation";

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

  let { data, form }: { data: PageData; form: ActionData } = $props();
  const speciesContextHref = $derived(canonicalHref(page.url.pathname + page.url.search + page.url.hash) ?? `/species/${data.taxon.species_code}`);
  // Part words link to Parts of a Bird (td-e4c6dd): in Similar species notes and in these
  // Wikipedia sections only (owner, 2026-10-16), on the drawing for this bird's family.
  const PART_TERM_SECTIONS = new Set(["Description", "Description and taxonomy"]);
  const partsDiagram = $derived(diagramForFamily(data.taxon.family_sci_name));
  // Coming back from a part link reopens the section it was in: a Wikipedia section
  // ("wiki-section-N"), or the Similar species card ("similar-species").
  let reopenedSections = $state<string[]>([]);
  function restoreSpecies({ ui }: { ui: NavigationUiState | null }) {
    reopenedSections = ui?.expandedIds ?? [];
    if (reopenedSections.includes("similar-species")) similarExpanded = true;
  }
  function adopt(label: string, originId: string, keepFocus = false) {
    return (event: MouseEvent) => navigationAction(data.user?.id, { label, originId, keepFocus })(event);
  }
  const ribbonGrid = $derived(data.ribbon.ok ? decodeRibbonGrid(data.ribbon.gridJson) : null);
  let distanceUnit = $state<DistanceUnit>("mi");
  function evidenceAsOf(value: string | Date): string {
    return new Date(value).toLocaleString("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  }

  let isViewer = $derived(data.user?.role === "viewer");
  // Reports are centered on the place Home was showing, or the saved home.
  let originName = $derived(data.originLabel ?? "home");

  // --- Species enrichment (About card) ------------------------------------
  let aboutExpanded = $state(false);
  let refreshBusy = $state(false);
  /** The last enrichment form pressed was the header's Refresh: its result shows there. */
  let flashAtHead = $state(false);
  let ribbonExpanded = $state(true);
  let similarExpanded = $state(true);
  // Every other card folds too (td-d16c18), open on each new species.
  const allCardsOpen = () => ({
    recorded: true,
    photos: true,
    identification: true,
    finding: true,
    bestTime: true,
    external: true,
    recent: true,
    nearest: true,
    about: true,
    learnMore: true,
  });
  let cardOpen = $state(allCardsOpen());
  let disclosureSpecies: string | undefined;
  $effect(() => {
    const code = data.taxon.species_code;
    if (code !== disclosureSpecies) {
      disclosureSpecies = code;
      ribbonExpanded = true;
      similarExpanded = true;
      cardOpen = allCardsOpen();
    }
  });
  const en = $derived(data.enrichment);

  // Track a queued manual refresh so the layout job chip picks it up.
  $effect(() => {
    const q = form && "queued" in form && form.queued ? form.queued : null;
    if (q) jobsPoll.track(q.jobId);
  });

  /**
   * Forecast drill for this species in one region, carrying THIS page's full
   * URL as returnTo — the forecast page turns that into a breadcrumb back to
   * the bird and, one level further, to the list this page was opened from
   * (Gaylon 2026-08-29: the drill was a dead end otherwise).
   */
  /**
   * Similar-species links point BACK HERE (td-57822b). The card used to be
   * handed THIS page's own back link, so tapping a look-alike skipped past
   * the very bird you were comparing it against — a dead end.
   *
   * The nested returnTo is stripped so an A -> B -> C chain cannot accumulate
   * an unbounded URL: every hop keeps its location context (lat/lng/dist/loc,
   * back) and gets exactly one level of "back to the bird", which is what the
   * comparison actually needs.
   */
  const similarReturnTo = $derived.by(() => {
    const p = new URLSearchParams(page.url.searchParams);
    p.delete("returnTo");
    const qs = p.toString();
    return page.url.pathname + (qs ? `?${qs}` : "");
  });

  // --- Streamed sections (plan Phase 9) -----------------------------------
  // Each streamed promise's LAST RESOLVED value is held per species and only
  // swapped when the new promise settles, so a jobsPoll invalidateAll() (or
  // any same-page reload) never blanks a populated section back to its
  // skeleton (AGY review). Navigating to a different species resets to the
  // skeleton via the derived species-code check.
  type StreamedResult<T> = { ok: true; data: T } | { ok: false; error: string };
  function retained<T>(get: () => Promise<StreamedResult<T>> | null, scope: () => string = () => data.taxon.species_code) {
    let view = $state<{ key: string; res: StreamedResult<T> } | null>(null);
    $effect(() => {
      const key = scope();
      const p = get();
      if (!p) return;
      let alive = true;
      void p.then((res) => {
        if (alive) view = { key, res };
      });
      return () => {
        alive = false;
      };
    });
    return {
      get current() {
        return view?.key === scope() ? view.res : null;
      },
    };
  }
  const nearbyView = retained(
    () => data.nearby,
    () => `${data.taxon.species_code}|nearby|${data.originLat ?? ""}|${data.originLng ?? ""}|${data.distKm}|${data.backDays}`,
  );
  const nearestView = retained(
    () => data.nearest,
    () => `${data.taxon.species_code}|nearest|${data.homeLat ?? ""}|${data.homeLng ?? ""}|${data.backDays}|${data.nearestKm}`,
  );

  // td-07eb28: Check reloads this card and, for a new Window, Recent reports
  // above it; both drop to placeholders while they load, so the controls would
  // slide. Hold them where they were tapped until both have settled, or until
  // the reader scrolls themselves.
  let releaseNearestHold: (() => void) | null = null;
  function holdNearestControls(form: HTMLFormElement) {
    releaseNearestHold?.();
    const startTop = form.getBoundingClientRect().top;
    const started = performance.now();
    let frame = 0;
    let settledFrames = 0;
    const release = () => {
      cancelAnimationFrame(frame);
      for (const type of ["touchstart", "wheel", "keydown"]) removeEventListener(type, release);
      releaseNearestHold = null;
    };
    const step = () => {
      if (!form.isConnected) return release();
      const drift = form.getBoundingClientRect().top - startTop;
      if (Math.abs(drift) > 1) window.scrollBy(0, drift);
      const settled =
        performance.now() - started > 300 &&
        navigating.to == null &&
        nearestView.current != null &&
        nearbyView.current != null;
      settledFrames = settled ? settledFrames + 1 : 0;
      if (settledFrames > 10 || performance.now() - started > 30_000) return release();
      frame = requestAnimationFrame(step);
    };
    for (const type of ["touchstart", "wheel", "keydown"]) addEventListener(type, release, { passive: true });
    releaseNearestHold = release;
    frame = requestAnimationFrame(step);
  }
  $effect(() => () => releaseNearestHold?.());
  // Stored alert lines wait until the live feeds have settled, then hide any
  // checklist those feeds already returned.
  const omittedAlerts = $derived.by((): StoredAlertReport[] => {
    if (nearbyView.current == null) return [];
    if (data.wantNearest && data.nearest != null && nearestView.current == null) return [];
    const live = [
      ...(nearbyView.current.ok ? nearbyView.current.data.rows : []),
      ...(nearestView.current?.ok ? nearestView.current.data.rows : []),
    ];
    return omittedAlertReports(data.alertReports, live);
  });
  // Recent reports is centered on a searched place when one was passed;
  // stored distances are from home, so those lines stay hidden there.
  const nearbyAlertLines = $derived(
    alertLinesNearHome(
      omittedAlerts,
      data.locationContext == null,
      data.distKm,
    ),
  );
  // Nearest is always centered on home, filtered by its own distance control.
  const closerAlertLines = $derived.by((): StoredAlertReport[] => {
    const nearest = nearestView.current;
    if (!data.wantNearest || !nearest?.ok) return [];
    const closestKm = nearest.data.rows.reduce(
      (min, row) =>
        row.distanceKm != null && row.distanceKm < min ? row.distanceKm : min,
      Number.POSITIVE_INFINITY,
    );
    const radiusKm =
      data.nearestKm === "any" ? Number.POSITIVE_INFINITY : data.nearestKm;
    return alertLinesCloserThan(
      alertLinesNearHome(omittedAlerts, true, radiusKm),
      closestKm,
    );
  });
  // Tide never rejects (server contract) — wrap to the same shape.
  const tideView = retained<TideResult | null>(() =>
    data.tide.then((t) => ({ ok: true as const, data: t })),
  );

  // --- Best-time-of-year peers (plan Phase 5) -----------------------------
  // Selection is client-side only: every peer carries its own curve, so
  // switching tabs re-renders the chart with no round trip.
  type PeerRow = NonNullable<PageData["forecastTeaser"]>["peers"][number];
  /** A region tapped in the migration ribbon's drill panel becomes a third,
   * client-only peer tab here (build spec td-59c2d0 TD-C, CODEX1 P1-4) —
   * never sent to the server, reset whenever the species changes. */
  type CardPeer = Omit<PeerRow, "kind"> & { kind: PeerRow["kind"] | "chart" };
  let selectedTeaserCode = $state<string | null>(null);
  let chartPeer = $state<CardPeer | null>(null);
  $effect(() => {
    // Reset to the server's default when navigating between species.
    selectedTeaserCode = data.forecastTeaser?.defaultLocCode ?? null;
    chartPeer = null;
  });
  // Every `ft.` dereference the old single-teaser card made becomes a read
  // of this list (or an `ft?.` fallback on `selectedPeer`) so the card still
  // renders when there is no server teaser at all but the ribbon's drill
  // supplied a chart peer (CODEX1 P1-4).
  const cardPeers = $derived<CardPeer[]>(
    chartPeer &&
      !(data.forecastTeaser?.peers ?? []).some((p) => p.locCode === chartPeer!.locCode)
      ? [...(data.forecastTeaser?.peers ?? []), chartPeer]
      : (data.forecastTeaser?.peers ?? []),
  );
  const selectedPeer = $derived(
    cardPeers.find((p) => p.locCode === selectedTeaserCode) ?? cardPeers[0] ?? null,
  );
  const hasBestTime = $derived(selectedPeer !== null);
  function peerKindLabel(
    kind: "closest" | "best" | "both" | "chart",
    poolSize: number,
  ): string {
    // "Best of N loaded regions": the qualifier lives in the label itself —
    // an unqualified "Best overall" across N-of-the-world regions is a false
    // claim (937bdb8 lesson; AGY review).
    if (kind === "closest") return "Closest with sightings";
    if (kind === "chart") return "From the chart";
    if (kind === "best")
      return poolSize === 1
        ? "Only loaded region with sightings"
        : `Best of ${poolSize} loaded regions`;
    return poolSize === 1
      ? "Only loaded region with sightings"
      : `Closest and best of ${poolSize} loaded regions`;
  }
  function onPeerTabKeydown(e: KeyboardEvent) {
    // Arrow-key navigation with roving tabindex (ARIA tabs pattern).
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const peers = cardPeers;
    if (peers.length < 2) return;
    e.preventDefault();
    const i = peers.findIndex((p) => p.locCode === selectedTeaserCode);
    const next =
      peers[(i + (e.key === "ArrowRight" ? 1 : peers.length - 1)) % peers.length];
    selectedTeaserCode = next.locCode;
    document.getElementById(`peer-tab-${next.locCode}`)?.focus();
  }

  // Local to this page (build spec td-59c2d0 TD-C) — nothing named `reduced`
  // exists here; the ribbon component samples its own copy independently.
  const reducedMotion = $derived(
    browser && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  /** A region tapped in the migration ribbon's drill panel (build spec TD-C):
   * build a third "From the chart" peer, select it, and scroll the
   * Best-time-of-year card into view. `tick()` first because the card may
   * not exist yet — with no server teaser at all, `chartPeer` is what makes
   * it render (CODEX1 P1-4). */
  async function onChartRegion(r: RibbonRegionRowClient) {
    chartPeer = {
      kind: "chart",
      locCode: r.locCode,
      containsHome: false,
      label: r.label,
      distanceKm: null,
      curve: r.curve,
      weeks: r.weeks,
      migration: r.migration,
      best: r.best,
      peakPhrase: r.peakPhrase,
      good: r.good,
    };
    selectedTeaserCode = r.locCode;
    await navigateToSection("best-time");
  }

  function forecastHref(regionCode: string): string {
    return withReturnTo(`/forecast/species?species=${encodeURIComponent(data.taxon.species_code)}&region=${encodeURIComponent(regionCode)}`, speciesContextHref, undefined, data.taxon.com_name);
  }

  // GROK P2-1/P2-2: keep the whole current query (location context, back —
  // whose default here is 14, not 7 — returnTo) and only add nearest=1.
  const nearestHref = $derived.by(() => {
    const p = new URLSearchParams(page.url.searchParams);
    p.set("nearest", "1");
    return `?${p.toString()}`;
  });
  const nearestContextParams = $derived.by(() =>
    [...page.url.searchParams.entries()].filter(([name]) =>
      !["nearest", "back", "nearestKm"].includes(name),
    ),
  );

  const IUCN_LABELS: Record<string, string> = {
    LC: "Least Concern",
    NT: "Near Threatened",
    VU: "Vulnerable",
    EN: "Endangered",
    CR: "Critically Endangered",
    EW: "Extinct in the Wild",
    EX: "Extinct",
    DD: "Data Deficient",
  };

  /**
   * Wikidata quantity claims can carry junk alongside real values (verified:
   * Gray Catbird has a 3.8 g best-rank mass) — only badge a range whose
   * spread is plausible (max ≤ 3× min), else stay silent rather than wrong.
   */
  function rangeBadge(
    min: number | undefined,
    max: number | undefined,
    unit: string,
  ): string | null {
    if (min == null || max == null || min <= 0) return null;
    if (max / min > 3) return null;
    const lo = Math.round(min);
    const hi = Math.round(max);
    return lo === hi ? `${lo} ${unit}` : `${lo}–${hi} ${unit}`;
  }
  const massBadge = $derived(
    rangeBadge(en?.facts?.mass_g_min, en?.facts?.mass_g_max, "g"),
  );
  const wingspanBadge = $derived(
    rangeBadge(en?.facts?.wingspan_cm_min, en?.facts?.wingspan_cm_max, "cm"),
  );
  // Gate on STORED prose, not the latest attempt's status — a transient
  // refresh failure keeps serving the preserved last-good revision instead
  // of hiding it for the whole retry window (CODEX1 P1 #3).
  const hasProse = $derived(!!en?.wikipedia_extract);
  const proseStale = $derived(hasProse && en?.wiki_status === "error");
  // "Finding this bird" (Phase 2): render only when AI content exists —
  // never an empty shell (GROK contract). The single refresh button lives
  // here when the card exists, on About otherwise.
  const hasFieldCraft = $derived(!!en?.field_craft);
  // Field-guide sample media (td-86a2b6 §11b).
  const hasMedia = $derived(
    data.sampleMedia.photo != null || data.sampleMedia.sounds.length > 0,
  );
  const hasIdentification = $derived(
    hasMedia ||
      data.sampleMedia.audioStatus === "restricted" ||
      (data.isAdmin && data.sampleMedia.status != null),
  );
  const hasSimilarSpecies = $derived(
    data.similar.similar.length > 0 ||
      data.similar.unresolved.length > 0 ||
      data.similar.inatStatus === "no_mapping" ||
      data.similar.inatStatus === "error",
  );
  const hasSeasonalDistribution = $derived(
    (data.ribbon.ok && ribbonGrid !== null) || !data.ribbon.ok,
  );
  // Every species, seen or not (td-27e137): an out-of-season or out-of-range
  // sighting of a bird already on the list is researched the same way.
  const hasNearestReports = $derived(data.hasApiKey && data.hasHome);
  // td-f5b8a3: every year's sightings around home, on eBird's own map.
  const nearestMapHref = $derived(
    ebirdMapHref(data.taxon.species_code, data.nearestMapArea?.box ?? null),
  );
  const hasAbout = $derived(data.taxon.category === "species");
  const tagGroups = $derived(groupTags(en?.tags ?? []));
  const aiGeneratedOn = $derived(
    en?.ai_generated_at
      ? new Date(en.ai_generated_at).toLocaleDateString()
      : null,
  );
  const hasFacts = $derived(
    !!en &&
      (en.iucn_status != null || massBadge != null || wingspanBadge != null),
  );
  // Attribution date = when the STORED prose was successfully retrieved —
  // never the failed-attempt clock (CODEX1 round 3).
  const retrievedOn = $derived(
    en?.wiki_ok_at ? new Date(en.wiki_ok_at).toLocaleDateString() : null,
  );
  // Read more only when the clamp actually hides content (GROK).
  let leadEl = $state<HTMLElement | null>(null);
  let leadOverflows = $state(false);
  $effect(() => {
    void en?.wikipedia_extract;
    if (leadEl && !aboutExpanded) {
      leadOverflows = leadEl.scrollHeight > leadEl.clientHeight + 2;
    }
  });
  const revisionPermalink = $derived(
    en?.wikipedia_title && en?.wikipedia_rev_id
      ? `https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(en.wikipedia_title.replace(/ /g, "_"))}&oldid=${en.wikipedia_rev_id}`
      : null,
  );

  const bowUrl = $derived(birdsOfTheWorldUrl(data.taxon, data.bowSubscriber));
  const links = $derived([
    {
      label: "eBird species page ↗",
      sub: "range maps, bar charts, photos",
      href: `https://ebird.org/species/${data.taxon.species_code}`,
    },
    // Subscribers only (Settings → Birds of the World), species only.
    ...(bowUrl
      ? [
          {
            label: "Birds of the World ↗",
            sub: "full species account (your subscription)",
            href: bowUrl,
          },
        ]
      : []),
    {
      label: "All About Birds ↗",
      sub: "ID tips, life history",
      // Cornell slugs strip punctuation — "Anna's" → Annas (td-09fdc0).
      href: allAboutBirdsUrl(data.taxon.com_name),
    },
    {
      label: "Macaulay Library ↗",
      sub: "photos, audio, video",
      href: `https://search.macaulaylibrary.org/catalog?taxonCode=${data.taxon.species_code}`,
    },
    {
      label: "xeno-canto ↗",
      sub: "sound recordings",
      // Direct species page when the enrichment cross-ID is known.
      href: en?.cross_ids?.xeno_canto_id
        ? `https://xeno-canto.org/species/${encodeURIComponent(en.cross_ids.xeno_canto_id)}`
        : `https://xeno-canto.org/explore?query=${encodeURIComponent(data.taxon.sci_name)}`,
    },
    {
      label: "iNaturalist ↗",
      sub: "observations & range",
      href: en?.cross_ids?.inat_taxon_id
        ? `https://www.inaturalist.org/taxa/${encodeURIComponent(en.cross_ids.inat_taxon_id)}`
        : `https://www.inaturalist.org/taxa/search?q=${encodeURIComponent(data.taxon.sci_name)}`,
    },
  ]);

  type SectionId =
    | "identification"
    | "similar-species"
    | "finding-this-bird"
    | "seasonal-distribution"
    | "best-time"
    | "other-sources"
    | "recent-reports"
    | "nearest-reports"
    | "about"
    | "learn-more";
  type OnPageSection = { id: SectionId; label: string; reveal?: () => void };
  const onPageSections = $derived.by<OnPageSection[]>(() => {
    const sections: OnPageSection[] = [];
    if (hasIdentification)
      sections.push({ id: "identification", label: "Identification" });
    if (hasSimilarSpecies)
      sections.push({
        id: "similar-species",
        label: "Similar species",
        reveal: () => (similarExpanded = true),
      });
    if (hasFieldCraft) sections.push({ id: "finding-this-bird", label: "Finding this bird" });
    if (hasSeasonalDistribution)
      sections.push({
        id: "seasonal-distribution",
        label: "Seasonal distribution",
        reveal: () => (ribbonExpanded = true),
      });
    if (hasBestTime) sections.push({ id: "best-time", label: "Best time" });
    if (data.externalSummary.length > 0) sections.push({ id: "other-sources", label: "Other sources" });
    sections.push({ id: "recent-reports", label: "Recent reports" });
    if (hasNearestReports) sections.push({ id: "nearest-reports", label: "Nearest reports" });
    if (hasAbout) sections.push({ id: "about", label: "About" });
    sections.push({ id: "learn-more", label: "Learn more" });
    return sections;
  });

  async function navigateToSection(id: SectionId, reveal?: () => void) {
    reveal?.();
    await tick();
    const target = document.getElementById(id);
    if (!target) return;
    // A folded card opens before the jump; its bind:open follows the toggle.
    const fold = target.closest("details");
    if (fold && !fold.open) fold.open = true;
    // SvelteKit's replaceState replaces the native history entry while retaining
    // page.state, which is where PathNavigation keeps the return trail.
    replaceState(sectionHref(page.url.pathname, page.url.search, id), page.state);
    target.scrollIntoView({
      block: "start",
      behavior: reducedMotion ? "auto" : "smooth",
    });
    target.focus({ preventScroll: true });
  }

  // A fold heading is also a jump target (focusable, outlined on focus). Tapping
  // it to fold or unfold must not focus it, or the jump outline appears.
  function keepFoldHeadingUnfocused(event: MouseEvent) {
    if ((event.target as Element | null)?.closest?.("summary > .section-target")) event.preventDefault();
  }

  function onSectionLinkClick(event: MouseEvent, section: OnPageSection) {
    if (!shouldEnhanceSectionLink(event)) return;
    event.preventDefault();
    void navigateToSection(section.id, section.reveal);
  }
</script>

<svelte:document onmousedown={keepFoldHeadingUnfocused} />

<svelte:head>
  <title>{data.taxon.com_name} — birds</title>
</svelte:head>

<div class="page">
  <header class="page-head">
    <PathNavigation contentReady={(data.nearby == null || nearbyView.current != null) && (data.nearest == null || nearestView.current != null)} accountId={data.user?.id} label={data.taxon.com_name} href={page.url.pathname + page.url.search + page.url.hash} fallbackHref={data.returnLink.href} fallbackLabel={data.returnLink.label} hasExplicitSource={data.returnLink.href !== "/"} onRestore={restoreSpecies} />
    <h1>
      {data.taxon.com_name}
      {#if data.seen}<Badge kind="seen" label="Seen" />{:else}<Badge
          kind="need"
          label="Need"
        />{/if}
    </h1>
    <p class="sub">
      <em>{data.taxon.sci_name}</em> · eBird code
      <code>{data.taxon.species_code}</code>
      {#if data.taxon.family}· {#if data.taxon.family_code}<a class="taxonomy-link path-focus-target" id={`species-family-${encodeURIComponent(data.taxon.family_code)}`} href={withReturnTo(taxonomyHref(data.taxon.family_code,data.taxon.species_code),speciesContextHref,undefined,data.taxon.com_name)} onclick={adopt('Taxonomy',`species-family-${encodeURIComponent(data.taxon.family_code)}`,true)}>{data.taxon.family}</a>{:else}{data.taxon.family}{/if}{/if}
      {#if data.taxon.order_name}· <a class="taxonomy-link path-focus-target" id={`species-order-${encodeURIComponent(data.taxon.order_name)}`} href={withReturnTo(taxonomyHref(null,undefined,data.taxon.order_name),speciesContextHref,undefined,data.taxon.com_name)} onclick={adopt('Taxonomy',`species-order-${encodeURIComponent(data.taxon.order_name)}`,true)}>{data.taxon.order_name}</a>{/if}
      <!-- first_seen is a calendar date ("2021-10-04"): a bare date parses as UTC
           midnight and showed the day before in the Americas, so read it as local. -->
      {#if data.seen?.first_seen}· first seen {new Date(
          `${data.seen.first_seen}T00:00:00`,
        ).toLocaleDateString()}{/if}
    </p>
    {#if data.user && data.taxon.category === 'species'}
      {#key `${data.user.id}:${data.taxon.species_code}`}
        <SpecialInterestToggle code={data.taxon.species_code} name={data.taxon.com_name} accountId={data.user.id} initialSaved={data.interest} />
        <a class="taxonomy-link path-focus-target" id="species-special-interest" href={withReturnTo("/special-interest", speciesContextHref, undefined, data.taxon.com_name)} onclick={adopt("Special interest", "species-special-interest")}>My Special interest species</a>
        <SpeciesViewed code={data.taxon.species_code} accountId={data.user.id} />
      {/key}
    {/if}
    {#if nearestMapHref && data.nearestMapArea}
      <!-- td-f5b8a3: older sightings, with their dates and checklists, live on
           eBird's map; the owner missed the link inside Nearest reports. -->
      <p class="sightings-map">
        <a href={nearestMapHref} target="_blank" rel="noopener"
          >Sightings {data.nearestMapArea.kind === "state"
            ? `in ${data.nearestMapArea.name}`
            : `near home (about ${formatDistance(data.nearestMapArea.km, distanceUnit)} each way)`}, every year, on eBird's map ↗</a
        >
        <span class="muted">— its points open the dates and checklists.</span>
      </p>
    {/if}
    <!-- One fixed place for every species, filled in or not: it used to sit at the
         foot of Finding this bird or About, and was missing when neither existed. -->
    {#if data.isAdmin && data.taxon.category === 'species'}
      <form
        method="POST"
        action="?/refresh_enrichment"
        class="admin-refresh"
        use:enhance={() => {
          refreshBusy = true;
          flashAtHead = true;
          return async ({ update }) => {
            try {
              await update();
            } finally {
              refreshBusy = false;
            }
          };
        }}
        aria-busy={refreshBusy}
      >
        <button type="submit" class="secondary" disabled={refreshBusy}>
          {refreshBusy ? "Refreshing…" : "↻ Refresh species data"}
        </button>
      </form>
      {#if flashAtHead && form && "message" in form && form.message}
        <p class="ok" role="status">{form.message}</p>
      {/if}
      {#if flashAtHead && form && "error" in form && form.error}
        <p class="err" role="alert">{form.error}</p>
      {/if}
    {/if}
  </header>

  <nav class="on-page" aria-label="On this page">
    <span class="on-page-label">On this page</span>
    <div class="on-page-links">
      {#each onPageSections as section (section.id)}
        <a
          href={`#${section.id}`}
          onclick={(event) => onSectionLinkClick(event, section)}
        >{section.label}</a>
      {/each}
    </div>
  </nav>

  {#if data.seen}
    <details class="card fold recorded-card" bind:open={cardOpen.recorded}>
      <summary><h2>{isViewer ? "Family list recorded sighting" : "Your recorded sighting"}</h2></summary>
      <p class="muted">
        This is your first-seen life-list record, not a complete checklist history
        or a public accepted report.
      </p>
      <RecordedSightingRow row={{ speciesCode: data.taxon.species_code, comName: data.taxon.com_name, firstSeen: data.seen.first_seen, locationName: data.seen.location_name, obsCount: data.seen.obs_count, subId: data.seen.sub_id, lat: data.seen.lat, lng: data.seen.lng }} {distanceUnit} />
    </details>
  {/if}

  {#if data.hasGallery}
    <details class="card fold" bind:open={cardOpen.photos}>
      <summary><h2>
        Your photos
        <span class="muted">
          {data.photos.length} on gaylon.photos
        </span>
      </h2></summary>
      {#if data.photos.length === 0}
        <p class="muted">
          No photos of this species yet — new uploads to gaylon.photos appear
          after the next
          <a href="/photos">gallery sync</a>.
        </p>
      {:else}
        <div class="strip">
          {#each data.photos as p (p.photo_id)}
            <a href={p.page_url} target="_blank" rel="noopener">
              <img loading="lazy" src={p.thumbnail} alt={data.taxon.com_name} />
            </a>
          {/each}
        </div>
      {/if}
    </details>
  {/if}

  {#if hasMedia || data.sampleMedia.audioStatus === "restricted" || (data.isAdmin && data.sampleMedia.status != null)}
    <SpeciesMediaCard
      media={data.sampleMedia}
      comName={data.taxon.com_name}
      isAdmin={data.isAdmin}
      bind:open={cardOpen.identification}
    />
  {/if}

  <SimilarSpeciesCard
    similar={data.similar.similar}
    unresolved={data.similar.unresolved}
    inatStatus={data.similar.inatStatus}
    backDays={data.backDays}
    returnTo={similarReturnTo}
    context={data.locationContext}
    bind:open={similarExpanded}
    accountId={data.user?.id}
    currentSpeciesName={data.taxon.com_name}
    {partsDiagram}
    area={data.similarArea}
    scope={data.similarScope}
    originLabel={data.originLabel}
    nearHref={similarScopeHref(page.url, "near")}
    allHref={similarScopeHref(page.url, "all")}
  />

  {#if hasFieldCraft}
    <details class="card fold" bind:open={cardOpen.finding}>
      <summary><h2 id="finding-this-bird" class="section-target" tabindex="-1">Finding this bird</h2></summary>
      {#if !flashAtHead && form && "message" in form && form.message}
        <p class="ok" role="status">{form.message}</p>
      {/if}
      {#if !flashAtHead && form && "error" in form && form.error}
        <p class="err" role="alert">{form.error}</p>
      {/if}
      <p class="fieldcraft">{en?.field_craft}</p>
      {#if en && en.tags_available === false}
        <!-- td-894144: never evaluated is not "no tags". -->
        <p class="muted tags-unavailable">Tags not yet available for this species.</p>
      {:else if tagGroups.length > 0}
        <div class="taggroups">
          {#each tagGroups as g (g.dimension)}
            <div class="taggroup">
              <span class="tagdim muted">{dimensionLabel(g.dimension)}</span>
              <span class="tagchips">
                {#each g.values as v (v)}
                  <span class="tag" class:tag-tide={g.dimension === "tide"}>
                    {tagLabel(g.dimension, v)}
                  </span>
                {/each}
              </span>
            </div>
          {/each}
        </div>
      {/if}
      {#if tideView.current?.ok && tideView.current.data}
        {@const t = tideView.current.data}
        <div class="tideline">
          <span class="tidehead"
            >🌊 Tide at {t.station.name}
            {#if t.stale}<Badge kind="stale" label="cached" />{/if}</span
          >
          <span class="tidetimes">
            {#if t.mode === "next"}
              {#if t.nextHigh}<span class="tideitem">{t.nextHigh.phrase}</span
                >{/if}
              {#if t.nextLow}<span class="tideitem">{t.nextLow.phrase}</span
                >{/if}
            {:else}
              {#each t.day as e, i (e.at + i)}
                <span class="tideitem"
                  >{tideWord(e.type)}
                  {e.timeLabel}&nbsp;({formatFeet(e.feetMllw)})</span
                >
              {/each}
            {/if}
          </span>
          <span class="tidestation"
            >{formatDistance(t.station.distanceKm, distanceUnit)} from {originName}
            · NOAA CO-OPS predictions, MLLW</span
          >
        </div>
      {/if}
      <p class="ai-attrib muted">
        AI-generated from the Wikipedia article{#if aiGeneratedOn}&nbsp;·
          {aiGeneratedOn}{/if} · verify in the field
        {#if tideView.current?.ok && tideView.current.data}
          · <a href={TIDE_ATTRIBUTION_URL} target="_blank" rel="noopener"
            >Tides: NOAA CO-OPS</a
          >
        {/if}
        ·
        <a class="path-focus-target" id="species-browse-field-guide-craft" href={withReturnTo("/species", speciesContextHref, undefined, data.taxon.com_name)} onclick={adopt("Field guide", "species-browse-field-guide-craft")}>Browse field guide →</a>
      </p>
    </details>
  {/if}

  <!-- Migration ribbon (build spec td-59c2d0 TD-C): a discriminated loader
       result, never rendered as plain absence (CODEX1 P2-10) — `ok, gridJson:
       null` (nothing loaded yet) renders nothing, `ok: false` renders a
       one-line failure, and only `ok, gridJson` renders the chart. -->
  {#if data.ribbon.ok && ribbonGrid}
    <details class="card ribbon-disclosure" bind:open={ribbonExpanded}>
      <summary>
        <h2 id="seasonal-distribution" class="section-target" tabindex="-1">Where it is through the year</h2>
        <span class="disclosure-label" aria-hidden="true">{ribbonExpanded ? "Hide" : "Show"}</span>
      </summary>
      <!-- Keep the chart mounted: closing retains month/view/drill state, and
           its ResizeObserver measures the available width on reopening. -->
      <MigrationRibbon
        grid={ribbonGrid}
        viewerId={data.user?.id ?? null}
        speciesCode={data.taxon.species_code}
        speciesName={data.taxon.com_name}
        onchartregion={onChartRegion}
      />
    </details>
  {:else if !data.ribbon.ok}
    <details class="card fold" bind:open={ribbonExpanded}>
      <summary><h2 id="seasonal-distribution" class="section-target" tabindex="-1">Where it is through the year</h2></summary>
      <p class="muted">The migration chart could not be loaded.</p>
    </details>
  {/if}

  {#if selectedPeer}
    {@const ft = data.forecastTeaser}
    <details class="card fold" bind:open={cardOpen.bestTime}>
      <summary><h2 id="best-time" class="section-target" tabindex="-1">Best time of year</h2></summary>
      <!-- Both picks as equal peers (plan Phase 5; AGY: a TABLIST, not a
           radiogroup — this selects which region's data a panel displays).
           The honesty qualifier lives IN the row label ("Best of N loaded
           regions"), where the claim is made (937bdb8 lesson). A region
           tapped in the migration ribbon's drill panel becomes a third
           "From the chart" tab (build spec td-59c2d0 TD-C, CODEX1 P1-4) —
           `cardPeers`/`ft?.` everywhere the card used to assume a server
           teaser existed. -->
      {#if cardPeers.length > 1}
        <div class="peer-tabs" role="tablist" aria-label="Region to chart">
          {#each cardPeers as peer (peer.locCode)}
            {@const active = peer.locCode === selectedTeaserCode}
            <button
              type="button"
              role="tab"
              id="peer-tab-{peer.locCode}"
              aria-selected={active}
              aria-controls="teaser-panel"
              tabindex={active ? 0 : -1}
              class:active
              onclick={() => (selectedTeaserCode = peer.locCode)}
              onkeydown={onPeerTabKeydown}
            >
              <span class="peer-kind">{peerKindLabel(peer.kind, ft?.poolSize ?? 0)}</span>
              <span class="peer-name">{peer.label}</span>
              <span class="peer-meta">
                {#if peer.containsHome}
                  you're here
                {:else if peer.kind === "closest" && peer.distanceKm != null}
                  ~{formatDistance(peer.distanceKm, distanceUnit)} to its edge
                {:else if peer.peakPhrase}
                  peaks {peer.peakPhrase}
                {:else if peer.best}
                  peak {MONTH_NAMES[peer.best.month - 1]}
                {/if}
              </span>
            </button>
          {/each}
        </div>
      {:else}
        <p class="peer-single">
          <strong>{peerKindLabel(selectedPeer.kind, ft?.poolSize ?? 0)}</strong>
          — {selectedPeer.label}
          {#if selectedPeer.containsHome}
            <span class="muted">· you're here</span>
          {:else if selectedPeer.distanceKm != null}
            <span class="muted"
              >· ~{formatDistance(selectedPeer.distanceKm, distanceUnit)} to its
              edge</span
            >
          {/if}
        </p>
        {#if ft && !ft.hasOrigin}
          <p class="muted">
            Set a home location in <a href="/settings">Settings</a> to see the
            closest region with sightings.
          </p>
        {/if}
      {/if}
      <!-- What the numbers mean (Gaylon 2026-08-31): these are WHOLE-REGION
           figures — a distance to a state's edge, and a frequency averaged
           over all of it. The county/hotspot drill is the precision path. -->
      <p class="peer-scope muted">
        Whole-region figures — distances are to the region itself, and
        frequencies average all of it.
      </p>
      <!-- The chart, its caption, AND the "Where should I go?" link live
           inside the tabpanel: the link target follows the selection, and
           outside aria-controls a screen-reader user would never be told it
           changed (AGY review). -->
      <div
        id="teaser-panel"
        role={cardPeers.length > 1 ? "tabpanel" : null}
        aria-labelledby={cardPeers.length > 1
          ? `peer-tab-${selectedTeaserCode}`
          : null}
      >
        <p class="muted peer-season">
          {#if selectedPeer.peakPhrase}
            peaks {selectedPeer.peakPhrase}
          {:else if selectedPeer.best}
            peak {MONTH_NAMES[selectedPeer.best.month - 1]}
          {:else}
            not reported in any month
          {/if}
          {#if selectedPeer.good.length > 1}
            · good {formatMonthWindow(selectedPeer.good)}
          {/if}
        </p>
        <FrequencyChart
          weeks={selectedPeer.weeks}
          months={selectedPeer.curve}
          highlightMonth={selectedPeer.best?.month ?? null}
          caption="Share of {selectedPeer.label} eBird checklists reporting {data
            .taxon.com_name}, by month"
        />
        {#if selectedPeer.migration}
          <p class="migration">🛫 {selectedPeer.migration}</p>
        {/if}
        <p class="muted">
          <a class="path-focus-target" id={`species-forecast-${encodeURIComponent(selectedPeer.locCode)}`} href={forecastHref(selectedPeer.locCode)} onclick={adopt(`Where to find ${data.taxon.com_name}`,`species-forecast-${encodeURIComponent(selectedPeer.locCode)}`)}>
            Where should I go? — county &amp; hotspot forecast →
          </a>
        </p>
      </div>
    </details>
  {/if}

  {#snippet storedAlertLines(rows: StoredAlertReport[])}
    {#if rows.length > 0}
      <div class="alert-evidence">
        <h3>From your alerts</h3>
        <p class="muted">
          These checklists were saved when a need alert was sent. The feeds
          checked just now did not return them.
        </p>
        {#each rows as report (alertReportKey(report))}
          <div class="alert-line">
            <div class="name">{report.locName}</div>
            <div class="meta">
              <span>{formatDistance(milesToKm(report.distanceMi), distanceUnit)} from home</span>
              <span class="muted">{formatAlertObsDt(report.obsDt)}</span>
              <span class="muted">Alerted {relativeAge(report.sentAt)}</span>
              {#if report.subId}
                <a
                  class="alert-link"
                  href={`https://ebird.org/checklist/${encodeURIComponent(report.subId)}`}
                  target="_blank"
                  rel="noopener">checklist ↗</a>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  {/snippet}

  {#if data.externalSummary.length > 0}
    <!-- Reports from other sources (td-eec7db Phase 3): only once a region
         with reports of this species has been loaded. -->
    <details class="card fold" bind:open={cardOpen.external}>
      <summary><h2 id="other-sources" class="section-target" tabindex="-1">Reported on other sources</h2></summary>
      <ExternalSpeciesSummary
        summaries={data.externalSummary}
        speciesCode={data.taxon.species_code}
        speciesName={data.taxon.com_name}
      />
    </details>
  {/if}

  <details class="card fold" bind:open={cardOpen.recent}>
    <summary><h2 id="recent-reports" class="section-target" tabindex="-1">
      Recent reports near {originName} — {windowPhrase(data.backDays)}
      {#if nearbyView.current?.ok && nearbyView.current.data.stale}<Badge
          kind="stale"
          label="cached"
        />{/if}
    </h2></summary>
    <div class="unit-control">
      <span>Units</span>
      <DistanceUnitToggle bind:unit={distanceUnit} />
    </div>
    {#if nearbyView.current?.ok && nearbyView.current.data.partial && nearbyView.current.data.rows.length > 0}
      <p class="muted">Some checked feeds were incomplete or unavailable; the reports shown may not be the closest.</p>
    {/if}
    {#if !data.hasApiKey || !data.hasOrigin}
      <p class="muted">
        {#if isViewer}
          Nearby reports aren't available on this account right now.
        {:else}
          Set your eBird API key and home location in <a href="/settings"
            >Settings</a
          > to see nearby reports.
        {/if}
      </p>
    {:else if nearbyView.current == null}
      <!-- Streamed (Phase 9): reserved height so settling never shifts the
           cards below (AGY P1 — the min-height IS the point). -->
      <Skeleton minHeight="220px" label="Checking recent reports…" />
    {:else if !nearbyView.current.ok}
      <p class="muted">{nearbyView.current.error}</p>
    {:else if nearbyView.current.data.rows.length === 0}
      <p class="muted">
        {#if nearbyView.current.data.partial}
          Some checked feeds were incomplete or unavailable, so this is not a complete look within {formatDistance(data.distKm, distanceUnit)} in this window. Other reports may be missing.
        {:else}
          No matching reports returned by the checked feeds within {formatDistance(data.distKm, distanceUnit)} in this window.
        {/if}
      </p>
    {:else}
      {#each nearbyView.current.data.rows as o (observationIdentity(o))}
        <div class="obs path-focus-target" id={`species-nearby-report-${observationIdentity(o).replace(/[^A-Za-z0-9_-]/g, "_")}`}>
          <div class="grow">
            <div class="name">
              {#if o.isHotspot && o.locId}
                <a
                  class="place-link"
                  href={withReturnTo(`/hotspots/${o.locId}`, speciesContextHref, undefined, data.taxon.com_name)}
                  onclick={adopt(o.locName, `species-nearby-report-${observationIdentity(o).replace(/[^A-Za-z0-9_-]/g, "_")}`)}>{o.locName}</a
                >
                <a
                  class="hotspot-badge"
                  href={`https://ebird.org/hotspot/${o.locId}`}
                  target="_blank"
                  rel="noopener"
                  title="Verified eBird hotspot">eBird hotspot ↗</a
                >
              {:else}
                {o.locName}
              {/if}
            </div>
            <div class="meta">
              {#if o.howMany != null}{o.howMany} {o.howMany === 1 ? "bird" : "birds"}{:else}<span class="muted">reported count unavailable</span>{/if}
              {#if o.obsValid === true}<span class="accepted">Accepted</span>{:else if o.obsValid === false}<span class="unconf">Unconfirmed</span>{:else}<span class="muted">Review status unavailable</span>{/if}
              {#if o.sources?.length}<span class="muted">source: {o.sources.join(" + ")}</span>{:else if o.source}<span class="muted">source: {o.source}</span>{/if}
              {#if o.fetchedAt}<span class="muted">fetched {evidenceAsOf(o.fetchedAt)}</span>{/if}
              {#if o.locationPrivate}<span
                  class="privloc"
                  title="Reported from someone's personal (non-hotspot) location"
                  >personal location</span
                >{/if}
              {#if o.subId}
                <a
                  class="cl"
                  href={`https://ebird.org/checklist/${o.subId}`}
                  target="_blank"
                  rel="noopener">checklist ↗</a
                >
              {/if}
            </div>
            <MapLink
              lat={o.lat}
              lng={o.lng}
              name={o.locName}
              googlePlaceId={o.googlePlaceId}
            />
          </div>
          <div class="right">
            {#if o.distanceKm != null}<div class="dist">
                {formatDistance(o.distanceKm, distanceUnit)}
              </div>{/if}
            <div class="when">{o.obsDt}</div>
          </div>
        </div>
      {/each}
    {/if}
    {@render storedAlertLines(nearbyAlertLines)}
  </details>

  {#if hasNearestReports}
    <!-- Nearest reports (td-a6c322): ON-DEMAND — the ?nearest=1 link makes it
         an SSR fetch the default page load never pays for (GROK pin). Any
         species, seen or not (td-27e137); measured from the saved home. -->
    <details class="card fold" bind:open={cardOpen.nearest}>
      <summary><h2 id="nearest-reports" class="section-target" tabindex="-1">
        Nearest reports — {data.nearestKm === "any" ? "any distance" : `within ${formatDistance(Number(data.nearestKm), distanceUnit)}`}
        {#if nearestView.current?.ok && nearestView.current.data.stale}<Badge
            kind="stale"
            label="cached"
          />{/if}
      </h2></summary>
      <!-- td-07eb28: a GET form navigates; without noscroll SvelteKit scrolls to the top,
           and holdNearestControls keeps the controls still while the cards reload. -->
      <form method="GET" class="nearest-controls" data-sveltekit-noscroll data-sveltekit-keepfocus onsubmit={(e) => holdNearestControls(e.currentTarget)}>
        <input type="hidden" name="nearest" value="1" />
        {#each nearestContextParams as [name, value]}
          <input type="hidden" {name} value={value} />
        {/each}
        <label>Window<select name="back">
          {#each [1, 7, 14, 30] as option}<option value={option} selected={data.backDays === option}>{option === 1 ? "Last 24 hours" : `Last ${option} days`}</option>{/each}
        </select></label>
        <label>Distance<select name="nearestKm">
          {#each ["any", 25, 50, 100, 250, 500] as option}<option value={option} selected={data.nearestKm === option}>{option === "any" ? "Any distance" : `Within ${formatDistance(Number(option), distanceUnit)}`}</option>{/each}
        </select></label>
        <button type="submit">Check</button>
      </form>
      <p class="muted evidence-note">
        Showing up to five closest reports returned by the checked feeds for
        {data.backDays === 1 ? " the last 24 hours" : ` the last ${data.backDays} days`}
        {data.nearestKm === "any" ? " at any distance" : ` within ${formatDistance(Number(data.nearestKm), distanceUnit)}`} from saved home. A finite distance is a result filter, not complete
        area coverage.
      </p>
      {#if nearestMapHref && data.nearestMapArea}
        <p class="muted map-all-years">
          For older sightings and their checklists:
          <a href={nearestMapHref} target="_blank" rel="noopener"
            >Every year {data.nearestMapArea.kind === "state"
              ? `in ${data.nearestMapArea.name}`
              : `near home (about ${formatDistance(data.nearestMapArea.km, distanceUnit)} each way)`} on eBird's map ↗</a
          >
        </p>
      {/if}
      {#if !data.wantNearest || data.nearest == null}
        <p class="muted">
          How far away is the closest current report in the selected window and distance?
        </p>
        <!-- Preserve every existing param (location context, back, returnTo)
             — a bare ?nearest=1 clobbered the query and silently retargeted
             the nearby card to home (GROK P2-1/P2-2). -->
        <a class="nearestcta" href={nearestHref} data-sveltekit-noscroll
          >Check nearest reports</a
        >
      {:else if nearestView.current == null}
        <Skeleton minHeight="140px" label="Checking nearest reports…" />
      {:else if !nearestView.current.ok}
        <p class="muted">{nearestView.current.error}</p>
      {:else if nearestView.current.data.rows.length === 0}
        {#if nearestView.current.data.via === "nearest"}
          <!-- eBird's own global lookup answered, and answered empty. -->
          <p class="muted">
            No matching reports returned by the checked feeds for the selected window and distance; other reports may be unavailable.
          </p>
        {:else}
          <!-- The region search cannot see everywhere: our seeded coverage has
               holes (regions eBird never geocoded, antimeridian regions with no
               usable bound), and a capped search stopped early. Saying "nowhere"
               would claim a search we did not run. -->
          <p class="muted">
            No reports in the {nearestView.current.data.searched.regions} regions
            searched.
            <a
              href="https://ebird.org/map/{data.taxon.species_code}"
              target="_blank"
              rel="noopener">See this species' map on eBird ↗</a
            >
          </p>
        {/if}
      {:else}
        {#each nearestView.current.data.rows as o (observationIdentity(o))}
          <div class="nrow path-focus-target" id={`species-nearest-report-${observationIdentity(o).replace(/[^A-Za-z0-9_-]/g, "_")}`}>
            <div class="nline1">
              {#if o.distanceKm != null}
                <span class="ndist"
                  >{formatDistance(o.distanceKm, distanceUnit)}</span
                >
              {/if}
              {#if isHotspotLocId(o.locId)}
                <!-- returnTo carries the full URL so Back reopens the card
                     with its context intact (GROK P3 on 3b12042). -->
                <a
                  class="nplace"
                  href={withReturnTo(`/hotspots/${o.locId}`, speciesContextHref, undefined, data.taxon.com_name)}
                  onclick={adopt(o.locName, `species-nearest-report-${observationIdentity(o).replace(/[^A-Za-z0-9_-]/g, "_")}`)}
                  >{o.locName}</a
                >
              {:else}
                <span class="nplace">{o.locName}</span>
                {#if o.locationPrivate}<span class="privloc"
                    >personal location</span
                  >{/if}
              {/if}
            </div>
            <div class="nline2">
              <span class="muted">{o.obsDt}</span>
              {#if o.howMany != null}<span class="muted">count {o.howMany}</span>{:else}<span class="muted">reported count unavailable</span>{/if}
              {#if o.obsValid === true}<span class="accepted">Accepted</span>{:else if o.obsValid === false}<span class="unconf">Unconfirmed</span>{:else}<span class="muted">Review status unavailable</span>{/if}
              {#if o.sources?.length}<span class="muted">source: {o.sources.join(" + ")}</span>{:else if o.source}<span class="muted">source: {o.source}</span>{/if}
              {#if o.fetchedAt}<span class="muted">fetched {evidenceAsOf(o.fetchedAt)}</span>{/if}
              <MapLink
                lat={o.lat}
                lng={o.lng}
                name={o.locName}
                googlePlaceId={o.googlePlaceId}
              />
              {#if o.subId}
                <a
                  class="cl"
                  href={`https://ebird.org/checklist/${o.subId}`}
                  target="_blank"
                  rel="noopener">checklist ↗</a
                >
              {/if}
            </div>
          </div>
        {/each}
      {/if}
      {#if nearestView.current?.ok && nearestView.current.data.partial}
        <p class="muted">Some checked feeds were unavailable; the reports shown are incomplete.</p>
      {/if}
      {@render storedAlertLines(closerAlertLines)}
      <!-- How the answer was reached, when that changes what it means. The
           direct lookup covers eBird's whole database; the region search covers
           the regions we hold, so it must say so rather than let the heading's
           "any distance" imply more than it proved. -->
      {#if nearestView.current?.ok && nearestView.current.data.via === "ladder"}
        <p class="muted nvia">
          {#if nearestView.current.data.rows.length > 0}
            Found by searching {nearestView.current.data.searched.regions} regions
            outward from home.
          {/if}
          {#if !nearestView.current.data.proven}
            Some closer regions couldn't be checked.
          {/if}
        </p>
      {/if}
    </details>
  {/if}

  {#if data.taxon.category === "species"}
    <details class="card fold" bind:open={cardOpen.about}>
      <summary><h2 id="about" class="section-target" tabindex="-1">
        About {data.taxon.com_name}
        {#if en?.iucn_status}
          <span
            class="iucn s-{en.iucn_status.toLowerCase()}"
            title={IUCN_LABELS[en.iucn_status] ?? en.iucn_status}
          >
            {en.iucn_status} · {IUCN_LABELS[en.iucn_status] ?? "IUCN status"}
          </span>
        {/if}
      </h2></summary>
      <!-- The Load Wikipedia notes flash: here only when the Finding card
           doesn't exist (GROK). The refresh flash shows beside its button. -->
      {#if !hasFieldCraft && !flashAtHead}
        {#if form && "message" in form && form.message}
          <p class="ok" role="status">{form.message}</p>
        {/if}
        {#if form && "error" in form && form.error}
          <p class="err" role="alert">{form.error}</p>
        {/if}
      {/if}
      {#if hasFacts && (massBadge || wingspanBadge)}
        <p class="facts muted">
          {#if massBadge}Mass {massBadge}{/if}
          {#if massBadge && wingspanBadge}·{/if}
          {#if wingspanBadge}Wingspan {wingspanBadge}{/if}
        </p>
      {/if}
      {#if hasProse}
        {#if proseStale}
          <p class="muted">
            ⚠ The last refresh failed — showing the previously fetched article
            text.
          </p>
        {/if}
        <p bind:this={leadEl} class="lead" class:clamped={!aboutExpanded}>
          {en?.wikipedia_extract}
        </p>
        {#if aboutExpanded || leadOverflows}
          <button
            type="button"
            class="readmore"
            aria-expanded={aboutExpanded}
            onclick={() => (aboutExpanded = !aboutExpanded)}
          >
            {aboutExpanded ? "Show less" : "Read more"}
          </button>
        {/if}
        {#each en?.wikipedia_sections ?? [] as s, si (s.title)}
          {@const sectionId = `wiki-section-${si}`}
          {@const blocks = sectionBlocks(s.text)}
          {@const linked = PART_TERM_SECTIONS.has(s.title)
            ? linkPartTerms(blocks.map((b) => (b.kind === "p" ? b.text : "")), partsDiagram)
            : null}
          <details class="wiki-section" open={reopenedSections.includes(sectionId)}>
            <summary>{s.title}</summary>
            <div class="section-text">
              {#each blocks as block, i (i)}
                {#if block.kind === "sub"}
                  <p class="subhead">{block.text}</p>
                {:else if linked}
                  <p><PartTermText segments={linked[i]} idPrefix={`part-term-desc-${si}`} accountId={data.user?.id} returnTo={speciesContextHref} returnLabel={data.taxon.com_name} ui={{ expandedIds: [sectionId] }} /></p>
                {:else}
                  <p>{block.text}</p>
                {/if}
              {/each}
            </div>
          </details>
        {/each}
        {#if en?.resolution === "no_sitelink" && en?.wiki_status === "ok"}
          <!-- Binomial-redirect fallback (GROK pin b): honest label when the
               article came via the scientific name, not a Wikidata sitelink. -->
          <p class="muted">
            Wikipedia has no sitelink for this taxon — showing "{en.wikipedia_title}".
          </p>
        {/if}
        <p class="wiki-attrib muted">
          Wikipedia · CC BY-SA 4.0{#if retrievedOn}&nbsp;· retrieved {retrievedOn}{/if}{#if !hasFieldCraft}
            · <a class="path-focus-target" id="species-browse-field-guide-wiki" href={withReturnTo("/species", speciesContextHref, undefined, data.taxon.com_name)} onclick={adopt("Field guide", "species-browse-field-guide-wiki")}>Browse field guide →</a>{/if}
        </p>
        <details class="wiki-license">
          <summary>Source &amp; license</summary>
          <p class="muted">
            Text excerpted, sectioned, and length-capped from the Wikipedia
            article
            {#if revisionPermalink}
              <a href={revisionPermalink} target="_blank" rel="noopener"
                >"{en?.wikipedia_title}" (this revision)</a
              >{:else}"{en?.wikipedia_title}"{/if}
            {#if en?.wikipedia_url}
              ·
              <a href={en.wikipedia_url} target="_blank" rel="noopener"
                >current article</a
              >
            {/if}
            · licensed
            <a
              href="https://creativecommons.org/licenses/by-sa/4.0/"
              target="_blank"
              rel="noopener">CC BY-SA 4.0</a
            >{#if retrievedOn}&nbsp;· retrieved {retrievedOn}{/if}. Authors are
            credited via the revision history linked above.
          </p>
        </details>
      {:else if en?.wiki_fetched_at}
        <p class="muted">
          No Wikipedia article for this species{en.resolution === "no_mapping"
            ? " (no Wikidata mapping)"
            : ""}{hasFacts ? " — facts above come from Wikidata." : "."}
          <a class="path-focus-target" id="species-browse-field-guide-missing" href={withReturnTo("/species", speciesContextHref, undefined, data.taxon.com_name)} onclick={adopt("Field guide", "species-browse-field-guide-missing")}>Browse field guide →</a>
        </p>
      {:else}
        <p class="muted">Wikipedia notes haven't been loaded yet.</p>
        <form
          method="POST"
          action="?/load_enrichment"
          use:enhance={() => {
            refreshBusy = true;
            flashAtHead = false;
            return async ({ update }) => {
              try {
                await update();
              } finally {
                refreshBusy = false;
              }
            };
          }}
          aria-busy={refreshBusy}
        >
          <button type="submit" class="secondary" disabled={refreshBusy}>
            {refreshBusy
              ? "Loading… this can take up to 20 seconds"
              : "Load Wikipedia notes"}
          </button>
        </form>
        <p class="muted" style="margin-top:6px;font-size:0.78rem">
          Adds Wikipedia notes to the shared field guide. Your sightings won't
          change.
        </p>
      {/if}
    </details>
  {/if}

  <details class="card fold" bind:open={cardOpen.learnMore}>
    <summary><h2 id="learn-more" class="section-target" tabindex="-1">Learn more</h2></summary>
    {#each links as l (l.href)}
      <div class="obs">
        <div class="grow">
          <div class="name">
            <a href={l.href} target="_blank" rel="noopener">{l.label}</a>
          </div>
          <div class="meta">{l.sub}</div>
        </div>
      </div>
    {/each}
  </details>

  <p class="attribution">
    Data from <a href="https://ebird.org" target="_blank" rel="noopener"
      >eBird.org</a
    >
    · photos on
    <a href="https://gaylon.photos/birds" target="_blank" rel="noopener"
      >gaylon.photos</a
    >{#if hasProse}
      · species text from
      <a href="https://en.wikipedia.org" target="_blank" rel="noopener"
        >Wikipedia</a
      > (CC BY-SA 4.0){/if}{#if hasMedia}
      · sample media from
      <a href="https://commons.wikimedia.org" target="_blank" rel="noopener"
        >Wikimedia Commons</a
      >
      and
      <a href="https://xeno-canto.org" target="_blank" rel="noopener"
        >xeno-canto</a
      >{/if}
  </p>
</div>

<style>
  .on-page {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin: 0 0 12px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--card);
  }
  .on-page-label {
    color: var(--muted);
    font-size: 0.82rem;
    font-weight: 700;
    white-space: nowrap;
  }
  .on-page-links {
    display: flex;
    flex: 1 1 240px;
    flex-wrap: wrap;
    gap: 2px 12px;
    min-width: 0;
  }
  .on-page a {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    color: var(--link);
    font-size: 0.9rem;
    font-weight: 600;
    overflow-wrap: anywhere;
    text-underline-offset: 2px;
  }
  .section-target {
    scroll-margin-top: calc(var(--nav-h) + 16px);
  }
  .section-target:focus {
    outline: 3px solid var(--accent);
    outline-offset: 3px;
  }
  .obs .place-link, .nplace { display: inline-flex; align-items: center; min-height: 48px; }
  .alert-evidence { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--border); }
  .alert-evidence h3 { margin: 0 0 4px; font-size: 1rem; }
  .alert-line { padding: 8px 0; }
  .alert-line .name { font-weight: 600; overflow-wrap: anywhere; }
  .alert-line .meta { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; }
  .alert-link {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    color: var(--link);
    font-weight: 600;
  }
  .taxonomy-link { display:inline-flex; align-items:center; min-height:48px; }
  .ribbon-disclosure > summary {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 48px;
    cursor: pointer;
    list-style: none;
  }
  .ribbon-disclosure > summary::-webkit-details-marker { display: none; }
  .ribbon-disclosure > summary::before { content: "▸"; flex: none; }
  .ribbon-disclosure[open] > summary::before { content: "▾"; }
  .ribbon-disclosure > summary h2 { flex: 1; margin: 0; }
  .ribbon-disclosure[open] > summary { margin-bottom: 0.75rem; }
  .ribbon-disclosure > summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
    border-radius: 4px;
  }
  .disclosure-label { color: var(--muted); font-size: 0.85rem; }
  .page {
    max-width: 1100px;
    margin: 0 auto;
    padding: 16px;
  }
  .page-head {
    margin: 4px 0 16px;
  }
  h1 {
    font-size: 1.4rem;
  }
  /* Best-time-of-year peer tabs (Phase 5). Selection is colour AND border
     AND aria-selected — never colour alone (cs.md). ≥48px tap targets. */
  .peer-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 4px 0 10px;
  }
  .peer-tabs [role="tab"] {
    flex: 1 1 240px;
    min-height: 48px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 8px 12px;
    border: 2px solid var(--border);
    border-radius: 8px;
    background: var(--card);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .peer-tabs [role="tab"].active {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .peer-kind {
    font-size: 0.78rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    color: var(--muted);
  }
  .peer-tabs [role="tab"].active .peer-kind {
    color: var(--accent);
  }
  .peer-name {
    font-weight: 600;
  }
  .peer-meta {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .peer-single {
    margin: 4px 0 6px;
  }
  .peer-season {
    margin: 0 0 6px;
  }
  .peer-scope {
    margin: 0 0 8px;
    font-size: 0.85rem;
  }
  .sub,
  .muted {
    color: var(--muted);
    font-size: 0.89rem;
  }
  code {
    font-size: 0.85em;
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
    margin-bottom: 10px;
  }
  /* Folding cards (td-d16c18): the whole heading row is the 48px control,
     with the same chevron as Similar species. */
  .fold > summary {
    display: flex;
    align-items: center;
    min-height: 48px;
    cursor: pointer;
    list-style: none;
  }
  .fold > summary::-webkit-details-marker {
    display: none;
  }
  .fold > summary::after {
    content: "▸";
    margin-left: auto;
    padding-left: 12px;
    color: var(--accent);
    font-size: 1.1em;
  }
  .fold[open] > summary::after {
    content: "▾";
  }
  .fold > summary h2 {
    margin: 0;
  }
  .fold[open] > summary {
    margin-bottom: 10px;
  }
  /* --- About card (species enrichment) --- */
  .iucn {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.03em;
    vertical-align: middle;
    /* Unknown/unmapped statuses fall back to neutral, never all-clear. */
    background: #e9ecef;
    color: #343a40;
  }
  /* Per-status tokens (GROK P1: EN in seen-green read as all-clear) —
     color + text, AAA-contrast pairs, escalating warmth with threat. */
  .iucn.s-lc {
    background: #d8ecd9;
    color: #1e4620;
  }
  .iucn.s-nt {
    background: #e8ecc9;
    color: #4a4d1d;
  }
  .iucn.s-vu {
    background: #fde8c8;
    color: #724200; /* ≥7:1 on this bg (GROK-measured AAA floor) */
  }
  .iucn.s-en {
    background: #fcd9cc;
    color: #842607;
  }
  .iucn.s-cr {
    background: #f8d0d4;
    color: #880e1a;
  }
  .iucn.s-ew,
  .iucn.s-ex {
    background: #43464a;
    color: #f4f5f6;
  }
  .iucn.s-dd {
    background: #e9ecef;
    color: #343a40;
  }
  .facts {
    margin-bottom: 8px;
  }
  /* --- Finding this bird (Phase 2) --- */
  .fieldcraft {
    line-height: 1.55;
    margin-bottom: 12px;
  }
  .taggroups {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 10px;
  }
  .taggroup {
    display: flex;
    gap: 10px;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .tagdim {
    font-size: 0.78rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    min-width: 84px;
    white-space: nowrap; /* "TIME OF DAY" must not wrap at 320px (GROK) */
  }
  .tagchips {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    padding: 4px 12px;
    min-height: 32px;
    border-radius: 16px;
    font-size: 0.82rem;
    font-weight: 600;
    background: var(--accent-soft);
    color: var(--tag-text);
    border: 1px solid var(--tag-border);
  }
  /* Tide chips: distinct token + the word "Tide" in the label (color+text,
     never color alone) — the td-47d6d5 payload. */
  .tag.tag-tide {
    background: var(--info-bg);
    color: var(--info-text);
    border: 1px solid var(--info-border);
  }
  /* Tide line (td-6a3d2e) — same tokens as .tag-tide (var(--info-bg) bg / #163e5e
     text = 9.16:1, AAA). Do NOT use .muted here: var(--muted) on var(--info-bg) is
     not guaranteed to hit 7:1. */
  .tideline {
    margin-top: 6px;
    margin-bottom: 10px;
    padding: 8px 10px;
    background: var(--info-bg);
    border-left: 3px solid var(--info-text);
    border-radius: 6px;
    font-size: 0.85rem;
    color: var(--info-text);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tidehead {
    font-weight: 700;
  }
  .tidetimes {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
  }
  .tidestation {
    font-size: 0.76rem;
  }
  .ai-attrib {
    font-size: 0.78rem;
  }
  .lead {
    white-space: pre-line;
    line-height: 1.5;
  }
  .lead.clamped {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 6;
    line-clamp: 6;
    overflow: hidden;
  }
  .readmore {
    background: none;
    border: none;
    color: var(--accent);
    font-weight: 600;
    padding: 8px 0;
    min-height: 48px;
    cursor: pointer;
  }
  .wiki-section {
    border-top: 1px solid var(--border);
  }
  .wiki-section summary,
  .wiki-license summary {
    min-height: 48px;
    display: flex;
    align-items: center;
    cursor: pointer;
    font-weight: 600;
    list-style: none;
  }
  .wiki-section summary::-webkit-details-marker,
  .wiki-license summary::-webkit-details-marker {
    display: none;
  }
  /* Visible affordance (GROK: hidden marker + muted ::after read as static
     headings) — accent-colored chevron, clearly a control. */
  .wiki-section summary::after,
  .wiki-license summary::after {
    content: "▸";
    margin-left: auto;
    padding-left: 12px;
    color: var(--accent);
    font-size: 1.1em;
  }
  .wiki-section[open] summary::after,
  .wiki-license[open] summary::after {
    content: "▾";
  }
  .section-text {
    line-height: 1.5;
    padding-bottom: 10px;
  }
  .section-text p {
    margin: 0 0 10px;
  }
  .section-text .subhead {
    font-weight: 700;
    font-size: 0.92rem;
    margin: 12px 0 6px;
  }
  .wiki-attrib {
    margin-top: 10px;
    font-size: 0.78rem;
  }
  .wiki-license summary {
    font-weight: 400;
    color: var(--muted);
    font-size: 0.78rem;
  }
  .ok {
    color: var(--seen-text);
  }
  .err {
    color: var(--danger);
  }
  button.secondary {
    min-height: 48px;
    padding: 8px 16px;
    border-radius: 8px;
    background: var(--card);
    color: var(--accent);
    border: 1px solid var(--accent);
    font-weight: 600;
    margin-top: 10px;
  }
  button.secondary:disabled {
    color: var(--muted);
    border-color: var(--muted);
    cursor: not-allowed;
  }
  .unit-control {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
    color: var(--muted);
    font-size: 0.83rem;
    font-weight: 600;
  }
  .card h2 .muted {
    font-weight: 400;
    font-size: 0.85rem;
  }
  .strip {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding-bottom: 4px;
  }
  .strip a {
    flex: 0 0 auto;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--border);
  }
  .strip img {
    display: block;
    height: 110px;
    width: auto;
  }
  .obs {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 0;
    border-top: 1px solid var(--border);
  }
  .obs:first-of-type {
    border-top: none;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .name {
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    font-weight: 700;
  }
  .place-link {
    color: var(--text);
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
  }
  .hotspot-badge {
    background: var(--info-bg);
    border: 1px solid var(--info-border);
    border-radius: 999px;
    color: var(--info-text);
    font-size: 0.68rem;
    font-weight: 800;
    letter-spacing: 0.02em;
    padding: 2px 7px;
    text-decoration: none;
    text-transform: uppercase;
  }
  .meta {
    color: var(--muted);
    font-size: 0.83rem;
    margin-top: 2px;
  }
  .right {
    text-align: right;
    flex-shrink: 0;
  }
  .dist {
    font-weight: 700;
    color: var(--accent);
    white-space: nowrap;
  }
  .when {
    color: var(--muted);
    font-size: 0.78rem;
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
  }
  /* Tier-1 (td-97b22e): fields that always crossed the wire, now shown. */
  .unconf {
    padding: 1px 8px;
    border-radius: 6px;
    font-size: 0.72rem;
    font-weight: 700;
    background: #fde8c8;
    color: #5f3700; /* 8.7:1 AAA (hotspot-page precedent) */
  }
  .accepted {
    color: var(--seen-text);
    font-weight: 700;
  }
  .privloc {
    color: var(--muted);
    font-size: 0.78rem;
    font-style: italic;
  }
  a.cl {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    color: var(--accent);
    font-weight: 600;
    font-size: 0.82rem;
    text-decoration: none;
    white-space: nowrap;
  }
  /* Nearest lifer rows: distance is the hero (AGY layout, GROK-pinned). */
  .nearestcta {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    padding: 10px 18px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    color: var(--accent);
    font-weight: 700;
    text-decoration: none;
  }
  .sightings-map {
    margin: 4px 0 0;
  }
  .sightings-map a {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    font-weight: 600;
  }
  .map-all-years {
    margin: 10px 0 0;
  }
  .map-all-years a {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
  }
  .nearest-controls {
    display: flex;
    gap: 8px;
    align-items: end;
    flex-wrap: wrap;
    margin: 8px 0 12px;
  }
  .nearest-controls label {
    display: grid;
    gap: 3px;
    font-size: 0.82rem;
  }
  .nearest-controls select,
  .nearest-controls button {
    min-height: 48px;
    font-size: 16px;
  }
  .nearest-controls button {
    padding: 8px 18px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 700;
  }
  .nrow {
    padding: 6px 0;
  }
  .nvia {
    margin-top: 8px;
    font-size: 0.82rem;
  }
  .nrow + .nrow {
    border-top: 1px solid var(--border);
  }
  .nline1 {
    display: flex;
    gap: 10px;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .ndist {
    font-weight: 800;
    font-size: 1.05rem;
    white-space: nowrap;
  }
  .nplace {
    font-weight: 600;
    color: inherit;
    text-decoration: none;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  a.nplace {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
  }
  @media (hover: hover) {
    a.nplace:hover {
      color: var(--accent);
    }
  }
  .nline2 {
    display: flex;
    gap: 8px 12px;
    align-items: center;
    flex-wrap: wrap;
    font-size: 0.85rem;
  }
  .migration {
    color: var(--text);
    font-weight: 600;
    font-size: 0.92rem;
    margin: 8px 0 0;
  }
</style>
