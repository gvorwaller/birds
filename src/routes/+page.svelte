<script lang="ts">
  import Badge from "$components/Badge.svelte";
  import BestPlaces from "$components/BestPlaces.svelte";
  import HotspotComparison from "$components/HotspotComparison.svelte";
  import DistanceUnitToggle from "$components/DistanceUnitToggle.svelte";
  import MapLink from "$components/MapLink.svelte";
  import RecordedSightingRow from "$components/RecordedSightingRow.svelte";
  import ObsMap, { type ObsPoint } from "$components/ObsMap.svelte";
  import PlaceMatches from "$components/PlaceMatches.svelte";
  import MapPicker, { type PickedLocation } from "$components/MapPicker.svelte";
  import { onMount, tick } from "svelte";
  import { page } from "$app/state";
  import PathNavigation from "$components/PathNavigation.svelte";
  import { navigationAction } from "$lib/navigation-context.svelte";
  import { afterNavigate, goto } from "$app/navigation";
  import { enhance } from "$app/forms";
  import { formatDistance, type DistanceUnit } from "$lib/geo";
  import { quietAreaMessage, reportDay } from "$lib/home-quiet-area";
  import { FORECAST_CALENDAR_TZ } from "$lib/forecast-calendar";
  import {
    buildPlaceIndex,
    placeMatchLookup,
    searchPlaces,
    speciesAtPlace,
  } from "$lib/place-search";
  import { homeUrlWithQuery } from "$lib/return-link";
  import { withReturnTo } from "$lib/navigation-context";
  import { nearestDistanceKm, sortNeedsByNearest } from "$lib/needs-sort";
  import {
    HOME_LISTS,
    HOME_LIST_LABEL,
    HOME_LIST_MEANING,
    homeListHref,
    parseHomeList,
    type HomeList,
  } from "$lib/home-list";
  import { speciesLinkHref } from "$lib/species-context";
  import { backOptionLabel, windowPhrase } from "$lib/time-windows";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();
  let distanceUnit = $state<DistanceUnit>("mi");

  // Minted here, not in the loader. `page.url` is populated under SSR as well
  // as on the client, and it is the only source that stays correct across a
  // client-side focus navigation — the loader deliberately never reads
  // `url.search` (see its INVARIANT note), so a server-built value would go
  // stale the moment `?loc=` changes and the species round trip would drop the
  // focused place.
  let returnTo = $derived(homeUrlWithQuery(page.url.search));

  // Read-only family accounts can't reach Settings, so never point them there.
  let isViewer = $derived(data.user?.role === "viewer");

  // Search area map chooser (td-8e21b8). Choosing a point writes its label
  // into the place box and submits the same GET form, so the current Within
  // and Window apply; the exact point rides along as lat/lng/pin (see
  // parsePlacePin). Dropping a marker needs JavaScript, so the button only
  // appears once the page has hydrated.
  const pickerId = "home-area-picker";
  let jsReady = $state(false);
  onMount(() => {
    jsReady = true;
  });
  let showPicker = $state(false);
  let picked = $state<PickedLocation | null>(null);
  // The point being submitted, held until the navigation it starts lands and
  // `data.pin` carries it instead.
  let submittedPick = $state<PickedLocation | null>(null);
  afterNavigate(() => {
    submittedPick = null;
  });
  let formPin = $derived(submittedPick ?? data.pin);
  let searchForm = $state<HTMLFormElement | undefined>();
  let pickButton = $state<HTMLButtonElement | undefined>();
  let pickerHeading = $state<HTMLHeadingElement | undefined>();

  async function openPicker() {
    picked = null;
    showPicker = true;
    await tick();
    pickerHeading?.focus({ preventScroll: true });
    pickerHeading?.scrollIntoView({ block: "start" });
  }

  async function closePicker() {
    showPicker = false;
    picked = null;
    await tick();
    pickButton?.focus();
  }

  async function searchPicked() {
    if (!picked) return;
    submittedPick = picked;
    showPicker = false;
    picked = null;
    await tick();
    searchForm?.requestSubmit();
    pickButton?.focus();
  }

  // Client-side species search across both lists (notable + needs). A matched
  // species expands to show every place in range it was reported.
  let q = $state("");
  let showAllNeeds = $state(false);
  let expanded = $state(new Set<string>());
  let needsSort = $state<"activity" | "nearest">("activity");
  // The All / Seen lenses mix enriched needs with single-report seen rows, so
  // an activity rank would compare unlike counts; they sort by report instead.
  let reportSort = $state<"latest" | "nearest">("latest");
  const NEEDS_PREVIEW = 25;

  let ql = $derived(q.trim().toLowerCase());
  let searching = $derived(ql.length > 0);
  function matches(n: { comName: string; sciName: string }): boolean {
    return (
      n.comName.toLowerCase().includes(ql) ||
      n.sciName.toLowerCase().includes(ql)
    );
  }

  // Tier-1 (td-97b22e): fetchedAt shipped on every view but rendered only
  // as a binary "cached" badge — the actual freshness time is the useful bit.
  // Explicit app time zone (the forecast-calendar precedent): the droplet
  // SSRs in UTC, so an undefined locale/zone painted "10:30 PM" for a
  // 6:30 PM ET fetch until hydration corrected it (GROK P2).
  function asOf(iso: string | Date): string {
    return (
      new Date(iso).toLocaleTimeString("en-US", {
        timeZone: FORECAST_CALENDAR_TZ,
        hour: "numeric",
        minute: "2-digit",
      }) + " ET"
    );
  }

  let notableAll = $derived(data.view?.notable ?? []);
  let recordedRows = $derived(
    (data.recordedSightings ?? []).filter(
      (row) => row.inWindow && row.inRadius,
    ),
  );
  let unresolvedRecordedRows = $derived(
    (data.recordedSightings ?? []).filter((row) => row.inWindow && row.locationUnavailable),
  );

  // --- Streamed enrichment (td-d561a8) --------------------------------------
  // The awaited base view renders immediately; the per-species fan-out lands
  // behind it and swaps in a needs list with real place data and the enriched
  // activity rank.
  //
  // Deliberately NOT forecast's retained pattern verbatim: there, a key change
  // blanks the section to a skeleton, because there the streamed section IS
  // the content. Here the awaited base is the content, so a key change must
  // render the NEW base at once — waiting ~2 s to redraw birds we already have
  // would give back the whole win. Only a same-key refresh (a jobsPoll
  // invalidateAll) keeps the last enriched value, so a background poll never
  // drops a populated list back to base rows.
  type EnrichRes = Awaited<NonNullable<typeof data.enrichment>>;
  let enrichView = $state<{ key: string; res: EnrichRes } | null>(null);
  const enrichKey = $derived(
    // A same-parameter invalidate may still return a different species set.
    // Include membership (order-independent) so the retained overlay cannot
    // render a species that has left the newly awaited base feed. When the set
    // is unchanged, jobsPoll refreshes still retain the populated overlay.
    `${data.location?.lat ?? ""},${data.location?.lng ?? ""}|${data.dist}|${data.back}|${(data.view?.needs ?? [])
      .map((n) => n.speciesCode)
      .sort()
      .join(",")}`,
  );
  $effect(() => {
    const key = enrichKey;
    const pr = data.enrichment;
    if (!pr) {
      enrichView = null;
      return;
    }
    let alive = true;
    void pr.then((res) => {
      if (alive) enrichView = { key, res };
    });
    // Guards against a promise that resolves after this page (or this key) is
    // gone writing its result into the live view.
    return () => {
      alive = false;
    };
  });
  let enrichment = $derived(
    enrichView?.key === enrichKey ? enrichView.res : null,
  );
  /** Requested but not yet settled — the place index is still two-phase. */
  let needsPending = $derived(data.enrichment != null && enrichment == null);
  let enrichError = $derived(
    enrichment && !enrichment.ok ? enrichment.error : null,
  );
  /** Skipped on purpose (never-synced life list) — not a failure. */
  let enrichSkipped = $derived(
    enrichment?.ok ? enrichment.data.skipped : false,
  );
  // Places may be missing because a call failed, because enrichment was
  // skipped, or because it simply hasn't landed yet. All three mean the same
  // thing to place-based UI: absence is not proof.
  let enrichPartial = $derived(
    needsPending ||
      !!enrichError ||
      (enrichment?.ok ? enrichment.data.partial : false),
  );
  // Enrichment staleness is reported, but NOT in a section header.
  //
  // The header badge answers "how fresh is the feed this section is built
  // from", and both headers are built from the three area calls — the Notable
  // list is never enriched at all, so ORing per-species staleness into its
  // badge would claim the notable feed was cached when it wasn't. It would
  // also insert a badge into an <h2> a second or two after paint, popping the
  // header layout (AGY). Surfaced in the needs card body instead, beside the
  // other stream-state copy, where a late line is expected.
  let enrichStale = $derived(enrichment?.ok ? enrichment.data.stale : false);

  let needsAll = $derived(
    (enrichment?.ok ? enrichment.data.needs : null) ?? data.view?.needs ?? [],
  );

  // --- All / Need / Seen lens (td-ee2b56) -----------------------------------
  // `?list=` is untracked by the loader, like `?loc=`: switching lens reuses
  // the loaded feed. Seen rows are the same area feed's already-seen species —
  // never enriched, so each describes only its latest report. Need is the
  // default and renders exactly the card Home always had.
  let seenAll = $derived(data.view?.seenRecent ?? []);
  let seenCodes = $derived(new Set(seenAll.map((n) => n.speciesCode)));
  let listParse = $derived(parseHomeList(page.url.searchParams));
  let list = $derived<HomeList>(listParse.list);
  let listAll = $derived(
    list === "need"
      ? needsAll
      : list === "seen"
        ? seenAll
        : [...needsAll, ...seenAll],
  );
  let listCounts = $derived<Record<HomeList, number>>({
    all: needsAll.length + seenAll.length,
    need: needsAll.length,
    seen: seenAll.length,
  });
  /** How the current lens names its species: "need(s)", "species", "seen species". */
  function listNoun(count: number): string {
    if (list === "need") return count === 1 ? "need" : "needs";
    return list === "seen" ? "seen species" : "species";
  }
  // Self-heal a hand-edited or stale value back to the canonical Need URL, the
  // way a stale `loc` is dropped; idempotent because the repair removes it.
  $effect(() => {
    if (listParse.valid) return;
    goto(homeListHref(page.url, "need"), {
      keepFocus: true,
      noScroll: true,
      replaceState: true,
    }).catch(() => {});
  });
  // Every per-species call failed. The stream still resolved `ok`, so without
  // this the page would sit on base rows indefinitely, indistinguishable from
  // a first paint that is about to fill in (GROK P3-c). Skipped enrichment has
  // its own copy and is not a failure.
  let enrichNoneLanded = $derived(
    !!enrichment?.ok &&
      !enrichment.data.skipped &&
      enrichment.data.partial &&
      needsAll.length > 0 &&
      needsAll.every((n) => !n.enriched),
  );

  // No species may render in both the Notable and Needs lists (item 2 of
  // 2026-08-11-forecast-ux-suggestions.md #7): a species that is both notable
  // and still needed stays in Needs, gains an extra "Notable" badge there, and
  // is dropped from the Notable list rather than shown twice. `allNotableCodes`
  // is built from the RAW list (before dropping) since that is what the Needs
  // badge below must test against; named apart from `mapPoints`' own
  // `notableCodes` local below, which dedups against the RENDERED list for a
  // different reason (see its comment) and must not be confused with this one.
  let needsCodes = $derived(new Set(needsAll.map((n) => n.speciesCode)));
  let allNotableCodes = $derived(
    new Set(notableAll.map((n) => n.speciesCode)),
  );
  let notableDeduped = $derived(
    notableAll.filter((n) => !needsCodes.has(n.speciesCode)),
  );

  // --- Place search + focus -------------------------------------------------
  // The index inverts the species→places data the loader already ships, so this
  // costs no extra requests. Rebuilt only when the view changes, never per
  // keystroke; only `searchPlaces` runs on input.
  // Two indexes, not one filtered: absorbing a seen report updates a place's
  // date, distance and hotspot fields, so a shared index would change what the
  // Need lens shows and how it ranks (CODEX1 P2-1). The Need lens keeps the
  // index it always had; All / Seen add the seen species.
  let needPlaceIndex = $derived(buildPlaceIndex(notableAll, needsAll));
  let fullPlaceIndex = $derived(buildPlaceIndex(notableAll, needsAll, seenAll));
  let placeIndex = $derived(list === "need" ? needPlaceIndex : fullPlaceIndex);
  let placeHits = $derived(searching ? searchPlaces(placeIndex, q) : []);

  // `?loc=` is the single source of truth. It is deliberately untracked by the
  // loader, so changing it is a client-side navigation that reuses server data.
  let focusKey = $derived(page.url.searchParams.get("loc"));
  // The lens's own index first; the full one only as a fallback, so a place
  // focused from All / Seen that has no needs stays focused in the Need lens
  // ("0 needs at …") instead of being cleared by the self-heal below.
  let focused = $derived(
    focusKey
      ? (placeIndex.find((p) => p.key === focusKey) ??
          fullPlaceIndex.find((p) => p.key === focusKey) ??
          null)
      : null,
  );

  function urlWithFocus(key: string | null): string {
    const u = new URL(page.url);
    if (key) u.searchParams.set("loc", key);
    else u.searchParams.delete("loc");
    return u.pathname + u.search;
  }

  function focusPlace(key: string | null, replace = false): Promise<void> {
    // No-op when nothing would change: a same-URL `goto` without
    // `replaceState` still pushes a history entry, so re-clicking the focused
    // row would stack duplicates and make Back look broken.
    if ((focusKey ?? null) === key) return Promise.resolve();
    // Rapid clicks overtake each other and SvelteKit rejects the loser with
    // "navigation aborted". The last one still wins, but an unhandled
    // rejection would surface as a console error.
    return goto(urlWithFocus(key), {
      keepFocus: true,
      noScroll: true,
      replaceState: replace,
    }).catch(() => {});
  }

  // td-2eca50: every place line in the bird cards can focus its place, so
  // Focus no longer needs a typed place name. Resolved the same way `focused`
  // is (lens index first, full index as fallback), and through the place's
  // member keys, so a coordinate-only line focuses the hotspot it folded into.
  let cardPlaceMatch = $derived(placeMatchLookup(placeIndex, fullPlaceIndex));
  let focusBarEl: HTMLDivElement | undefined = $state();

  // The tapped line is usually far down the page, and focusing shrinks the
  // lists under it, so `noScroll` would leave the reader somewhere unrelated.
  // Bring the focus bar (place name + Clear) into view and move keyboard focus
  // there: the tapped button is gone once a place is focused. Back returns to
  // the card, since the focus is its own history entry.
  async function focusFromCard(key: string) {
    if (focusKey === key) return;
    await focusPlace(key);
    if (page.url.searchParams.get("loc") !== key) return;
    await tick();
    focusBarEl?.scrollIntoView({ block: "start" });
    focusBarEl?.focus({ preventScroll: true });
  }

  // Self-heal: a radius/window/place change rebuilds the index, and the focused
  // key may no longer exist in it — as can a hand-edited or shared stale `loc`.
  //
  // No `placeIndex.length > 0` guard: `placeIndex` is derived synchronously from
  // `data`, so it is never transiently unbuilt, and requiring a non-empty index
  // meant a stale `loc` survived forever in exactly the states that have no
  // index at all (eBird error, no key, no home — `view` is null). Idempotent
  // because the repair drops `loc` from `page.url`, making this condition false.
  //
  // Frozen while enrichment is in flight (td-d561a8 §1g): the index is built
  // in two phases now, so a place the user just tapped can be absent from the
  // base half and present in the enriched half. Repairing on the base half
  // would silently clear a live focus ~2 s after paint. A key that is still
  // missing once the stream settles is genuinely gone, and repairs then.
  $effect(() => {
    if (needsPending) return;
    if (focusKey && !focused) focusPlace(null, true);
  });

  // Focus REPLACES the species-name predicate rather than ANDing with it: no
  // species is named "hugenot", so intersecting the two would empty both lists.
  // The typed text stays put so the Places group and escape hatch remain usable.
  let notableShown = $derived(
    focused
      ? speciesAtPlace(focused, notableDeduped)
      : searching
        ? notableDeduped.filter(matches)
        : notableDeduped,
  );
  let listMatched = $derived(
    focused
      ? speciesAtPlace(focused, listAll)
      : searching
        ? listAll.filter(matches)
        : listAll,
  );
  // Need lens: "Activity" is a no-op (needs already arrive in that order from
  // the loader); "Nearest" is the only client-side reorder. All / Seen sort by
  // latest report or nearest. Applied before the preview slice so the sort
  // choice also governs which 25 are shown by default, not just their order
  // once expanded.
  let listSorted = $derived.by(() => {
    const nearest = list === "need" ? needsSort === "nearest" : reportSort === "nearest";
    const sorted = nearest
      ? sortNeedsByNearest(listMatched)
      : list === "need"
        ? listMatched
        : [...listMatched].sort(
            (a, b) =>
              b.lastObsDt.localeCompare(a.lastObsDt) ||
              a.comName.localeCompare(b.comName),
          );
    // Notable rows stay above the 25-row fold so notable needs don't vanish
    // from both lists after the Notable→Needs dedup.
    if (nearest || searching || focused || showAllNeeds) return sorted;
    const notable = sorted.filter((n) => allNotableCodes.has(n.speciesCode));
    const rest = sorted.filter((n) => !allNotableCodes.has(n.speciesCode));
    return [...notable, ...rest];
  });
  let listShown = $derived(
    searching || focused || showAllNeeds
      ? listSorted
      : listSorted.slice(0, NEEDS_PREVIEW),
  );

  // Escape hatch when nothing in the loaded reports matches: re-run the real
  // geocoder. Built with URL/URLSearchParams so a query containing `&`, `#` or
  // existing percent-escapes cannot change the link's meaning.
  let geocodeHref = $derived.by(() => {
    const params = new URLSearchParams();
    params.set("place", q.trim());
    params.set("dist", String(data.dist));
    params.set("back", String(data.back));
    return `/?${params.toString()}`;
  });

  function toggleExpand(code: string) {
    const next = new Set(expanded);
    next.has(code) ? next.delete(code) : next.add(code);
    expanded = next;
  }

  // Carry the selected origin into the species drilldown, but only once the
  // view has moved off the plain saved-home default — that path keeps its
  // historical behavior of loading reports around home at the species radius.
  let speciesContext = $derived(
    data.location && !data.usingSavedHome
      ? {
          lat: data.location.lat,
          lng: data.location.lng,
          distKm: data.dist,
          label: data.location.label,
        }
      : null,
  );
  function speciesHref(code: string): string {
    return speciesLinkHref(code, {
      backDays: data.back,
      returnTo,
      context: speciesContext,
    });
  }
  function recordedOrigin(row: { speciesCode: string; firstSeen: string | null; locationName: string | null; subId: string | null }) {
    return `home-recorded-${encodeURIComponent(`${row.speciesCode}|${row.subId ?? row.firstSeen ?? 'undated'}|${row.locationName ?? 'none'}`)}`;
  }
  function recordedAction(row: { speciesCode: string; comName: string; firstSeen: string | null; locationName: string | null; subId: string | null }) {
    return navigationAction(data.user?.id, { label: row.comName, originId: recordedOrigin(row) });
  }
  // `focused` matters independently of `searching`: a cold or shared `?loc=`
  // URL arrives with an empty query box, and without this the focused cards
  // would render no place details at all.
  let showPlaces = $derived(
    (code: string) => searching || !!focused || expanded.has(code),
  );

  // Null while focused. `ObsMap` always extends its bounds with `center` and
  // counts entries rather than unique coordinates, so passing the focused
  // coordinates *and* a marker at those same coordinates would score 2 points
  // and run `fitBounds` on a zero-area box. With no center, one marker takes
  // the single-point `setCenter` + `setZoom` path — a predictable focus zoom.
  let mapCenter = $derived(
    focused
      ? null
      : data.location
        ? { lat: data.location.lat, lng: data.location.lng }
        : null,
  );
  // Refit the viewport only on a deliberate change of what the map is showing
  // — location, radius, window, focus, or the search text. Enrichment landing
  // changes `points` too, and without this the map would snap back to a fitted
  // viewport ~2 s after paint, mid-pan (td-d561a8 §1h).
  let mapFitKey = $derived(
    `${data.location?.lat ?? ""},${data.location?.lng ?? ""}|${data.dist}|${data.back}|${list}|${focusKey ?? ""}|${searching ? ql : ""}`,
  );
  // The map mirrors the visible lists: a pin per shown species by default, or
  // every place of each matched species while searching.
  let mapPoints = $derived.by<ObsPoint[]>(() => {
    if (!data.view || !data.location) return [];

    // Focused: one aggregate marker for the place itself. Emitting a pin per
    // species would stack them all on identical coordinates.
    if (focused) {
      const needCount = focused.needCodes.size;
      const rareCount = focused.notableCodes.size;
      const seenCount = list === "need" ? 0 : focused.seenCodes.size;
      return [
        {
          lat: focused.lat,
          lng: focused.lng,
          title: focused.locName,
          sub: [
            needCount ? `${needCount} ${needCount === 1 ? "need" : "needs"}` : "",
            rareCount
              ? `${rareCount} ${rareCount === 1 ? "rarity" : "rarities"}`
              : "",
            seenCount ? `${seenCount} seen` : "",
          ]
            .filter(Boolean)
            .join(" · "),
          kind: focusedPinKind,
        },
      ];
    }

    const pts: ObsPoint[] = [
      {
        lat: data.location.lat,
        lng: data.location.lng,
        title: data.location.label,
        kind: "home",
      },
    ];
    if (searching) {
      for (const n of notableShown) {
        for (const pl of n.places) {
          pts.push({
            lat: pl.lat,
            lng: pl.lng,
            title: n.comName,
            sub: ["Notable", pl.locName].filter(Boolean).join(" · "),
            href: speciesHref(n.speciesCode),
            kind: "notable",
          });
        }
      }
      for (const n of listMatched) {
        const seen = seenCodes.has(n.speciesCode);
        // A seen rarity already has its Notable pin; don't stack a second one.
        if (seen && notableShownCodes.has(n.speciesCode)) continue;
        for (const pl of n.places) {
          pts.push({
            lat: pl.lat,
            lng: pl.lng,
            title: n.comName,
            sub: seen ? ["Seen", pl.locName].filter(Boolean).join(" · ") : pl.locName,
            href: speciesHref(n.speciesCode),
            kind: seen ? "seen" : "need",
          });
        }
      }
      return pts;
    }
    // Every eBird hotspot in range, reported in the window or not (td-7a4721):
    // drawn first, so the bird pins sit on top.
    for (const h of data.hotspots ?? []) {
      pts.push({
        lat: h.lat,
        lng: h.lng,
        title: h.locName,
        sub: hotspotSummary(h),
        placeName: h.locName,
        href: withReturnTo(`/hotspots/${encodeURIComponent(h.locId)}`, page.url.pathname + page.url.search + page.url.hash, undefined, "Home"),
        linkText: "Hotspot page →",
        kind: "hotspot",
      });
    }
    for (const n of notableShown) {
      pts.push({
        lat: n.lastLat,
        lng: n.lastLng,
        title: n.comName,
        sub: ["Notable", n.locations[0]].filter(Boolean).join(" · "),
        href: speciesHref(n.speciesCode),
        kind: "notable",
      });
    }
    for (const n of listShown) {
      const seen = seenCodes.has(n.speciesCode);
      if (seen && notableShownCodes.has(n.speciesCode)) continue;
      pts.push({
        lat: n.lastLat,
        lng: n.lastLng,
        title: n.comName,
        sub: seen
          ? ["Seen", n.locations[0]].filter(Boolean).join(" · ")
          : (n.locations[0] ?? ""),
        href: speciesHref(n.speciesCode),
        kind: seen ? "seen" : "need",
      });
    }
    return pts;
  });
  /** "eBird hotspot · last report Sep 9, 2026 · 30 species · seasonal data". */
  function hotspotSummary(h: NonNullable<typeof data.hotspots>[number]): string {
    const last = reportDay(h.latestObsDt);
    return [
      "eBird hotspot",
      last ? `last report ${last}` : "no reports yet",
      h.numSpeciesAllTime != null ? `${h.numSpeciesAllTime} species` : "",
      h.downloaded ? "seasonal data" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  // An area with no reports at all in range (td-a54f8c).
  let quietAreaText = $derived(
    quietAreaMessage(formatDistance(data.dist, distanceUnit), windowPhrase(data.back), data.hotspots ?? []),
  );
  let notableShownCodes = $derived(
    new Set(notableShown.map((n) => n.speciesCode)),
  );
  // Rarity wins, then a need; a place with only seen birds (All / Seen lens,
  // or a focus carried over from one) gets the seen pin.
  let focusedPinKind = $derived<ObsPoint["kind"]>(
    !focused
      ? "need"
      : focused.notableCodes.size > 0
        ? "notable"
        : focused.needCodes.size > 0 || focused.seenCodes.size === 0
          ? "need"
          : "seen",
  );
  /** A seen pin is on the map right now, so the legend must name it. */
  let mapHasSeen = $derived(
    !focused &&
      list !== "need" &&
      (searching ? listMatched : listShown).some(
        (n) =>
          seenCodes.has(n.speciesCode) &&
          !notableShownCodes.has(n.speciesCode),
      ),
  );
</script>

<!-- td-2eca50: Focus on one place line of a bird card. Hidden while a place is
     focused (every card then shows only that place; the focus bar has Clear),
     and on a line whose place is in no index, which has nothing to focus. -->
{#snippet cardFocus(pl: { locId: string | null; lat: number; lng: number })}
  {#if !focused}
    {@const m = cardPlaceMatch(pl)}
    {#if m}
      <button
        type="button"
        class="card-focus"
        aria-label={`Focus on ${m.locName}`}
        title={`Show only the birds reported at ${m.locName}`}
        onclick={() => focusFromCard(m.key)}>◎ Focus</button
      >
    {/if}
  {/if}
{/snippet}

<svelte:head>
  <title>Home — birds</title>
</svelte:head>

<div class="page">
  <PathNavigation accountId={data.user?.id} label="Home" href={page.url.pathname + page.url.search + page.url.hash} fallbackHref="/" fallbackLabel="Home" hideWhenNoPath />
  <header class="page-head">
    <h1>Home</h1>
    <p class="sub">
      Find birds you need near home or anywhere you plan to go.
    </p>
  </header>

  <!-- Moved up from the bottom of the page (item 5): a compact strip so it
       stays out of the way of the Needs/Notable content on a mobile screen,
       rather than a full "card" of rows the user has to scroll past to reach
       it. -->
  <details class="card glance" open>
    <summary><h2>At a glance</h2></summary>
    <div class="glance-content">
    <div class="glance-item">
      <span class="glance-label">Life list</span>
      <span class="glance-value">{data.seenCount}</span>
    </div>
    {#if data.hasGallery}
      <div class="glance-item">
        <span class="glance-label"><a href="/photos">Photos</a></span>
        <span class="glance-value">{data.photoCount}</span>
      </div>
    {/if}
    <div class="glance-item glance-sync">
      <span class="glance-label">Sync</span>
      <span class="glance-value">
        {#if data.lifeListSyncedAt}
          <span title={new Date(data.lifeListSyncedAt).toLocaleString()}
            >{new Date(data.lifeListSyncedAt).toLocaleDateString()}</span
          >
          {#if data.lifeListStatus === "error" && !isViewer}<Badge
              kind="notable"
              label="sync error"
            />{/if}
        {:else if isViewer}
          not synced
        {:else}
          <a href="/settings">not synced</a>
        {/if}
        <!-- td-b52a90: an eBird sync or a CSV import can leave the list
             incomplete, with or without an eBird sync timestamp. -->
        {#if data.lifeListStatus === "partial" && !isViewer}<a href="/settings"
            ><Badge kind="stale" label="sync incomplete" /></a
          >{/if}
      </span>
    </div>
    </div>
  </details>

  <details class="card" open>
    <summary><h2>Search area</h2></summary>
    <!-- POST so that searching is what Home remembers (td-9304cd); the action
         answers with the ordinary shareable GET URL. Loading a URL never
         changes the remembered search. -->
    <form
      method="POST"
      action="?/search"
      class="filters"
      bind:this={searchForm}
      use:enhance
    >
      {#if formPin}
        <input type="hidden" name="lat" value={formPin.lat.toFixed(5)} />
        <input type="hidden" name="lng" value={formPin.lng.toFixed(5)} />
        <input type="hidden" name="pin" value={formPin.label} />
      {/if}
      <div class="grow-field place-field">
        <label for="home-place">View a different area</label>
        <div class="place-row">
          <input
            id="home-place"
            type="text"
            name="place"
            placeholder={data.showingHome && data.location
              ? `${data.location.label} (saved home)`
              : "View a different area…"}
            value={formPin?.label ??
              (data.showingHome ? "" : (data.location?.label ?? ""))}
            list="place-suggestions"
          />
          {#if jsReady}
            <button
              bind:this={pickButton}
              type="button"
              class="secondary"
              aria-expanded={showPicker}
              aria-controls={pickerId}
              onclick={() => (showPicker ? closePicker() : openPicker())}
            >
              📍 Pick on map
            </button>
          {/if}
        </div>
        <datalist id="place-suggestions">
          {#each data.suggestions as s (s)}
            <option value={s}></option>
          {/each}
        </datalist>
      </div>
      <label>
        <span>Within</span>
        <select name="dist">
          {#each data.radiusOptionsKm as km (km)}
            <option value={km} selected={data.dist === km}
              >{formatDistance(km, distanceUnit)}</option
            >
          {/each}
        </select>
      </label>
      <label>
        <span>Window</span>
        <select name="back">
          {#each data.backOptions as d (d)}
            <option value={d} selected={data.back === d}
              >{backOptionLabel(d)}</option
            >
          {/each}
        </select>
      </label>
      <div class="unit-control">
        <span>Units</span>
        <DistanceUnitToggle bind:unit={distanceUnit} />
      </div>
      <button type="submit">Search</button>
    </form>
    <!-- Outside the form: MapPicker holds its own place-search <form>, and
         forms cannot nest. -->
    {#if showPicker}
      <section
        id={pickerId}
        class="picker-wrap"
        aria-labelledby="home-area-picker-heading"
      >
        <h3
          bind:this={pickerHeading}
          id="home-area-picker-heading"
          tabindex="-1"
        >
          Choose the search area on the map
        </h3>
        <p class="muted">
          Search for a place or tap the map (drag the pin to fine-tune). Home
          then searches around that exact point using the Within and Window
          above.
        </p>
        <MapPicker
          bind:selected={picked}
          initialLat={data.location?.lat ?? null}
          initialLng={data.location?.lng ?? null}
          initialLabel={data.location?.label}
        />
        <div class="picker-actions">
          <button type="button" onclick={searchPicked} disabled={!picked}>
            {picked ? `Search near ${picked.label}` : "Choose a point first"}
          </button>
          <button type="button" class="secondary" onclick={closePicker}
            >Cancel</button
          >
        </div>
      </section>
    {/if}
    <!-- Not only when a place resolved: an account without a saved home can
         have just a remembered Within or Window, and must still be able to
         clear it (CODEX1). -->
    {#if data.location || data.canReset}
      <div class="loc">
        {#if data.location}
          <p class="muted loc-text">
            📍 {data.location.label} · within {formatDistance(
              data.dist,
              distanceUnit,
            )} · {windowPhrase(data.back)}
          </p>
        {/if}
        {#if data.canReset}
          <!-- Forgets the searched place *and* the radius, keeping only the
               chosen report window, so it is a reset to both saved defaults,
               not just a re-centering on home. Without a saved home it just
               clears the remembered search. -->
          <form method="POST" action="?/reset" use:enhance>
            <input type="hidden" name="back" value={data.back} />
            <button type="submit" class="reset-home"
              >↺ {data.hasHome ? "Reset home defaults" : "Clear this search"}</button
            >
          </form>
        {/if}
      </div>
    {/if}
  </details>

  {#if data.needsLocation}
    <details class="card" open>
      <summary><h2>Pick a place to start</h2></summary>
      <p class="muted">
        {#if isViewer}
          Search a place above to see needs and notable reports.
        {:else}
          Search a place above, or <a href="/settings"
            >set your home location</a
          > to default to it.
        {/if}
      </p>
    </details>
  {/if}

  <!-- td-4acf1a: until both the key and the life list are in, point at Get
       started (viewers keep their own line: the data is the owner's). -->
  {#if isViewer ? !data.hasApiKey : !data.hasApiKey || data.seenCount === 0}
    <details class="card" open>
      <summary><h2>Get set up</h2></summary>
      <p class="muted">
        {#if isViewer}
          Live eBird data isn't available on this account right now.
        {:else}
          {#if !data.hasApiKey}Add your free eBird API key and your life list{:else}Bring in your life list{/if}
          to see your needs and notable reports.
          {#if data.seenCount === 0}Until your life list is in, every bird shows as one you need.{/if}
          <a href="/welcome">Get started</a>
        {/if}
      </p>
    </details>
  {/if}

  <!-- Guarded on the location, NOT on `mapCenter`: focus mode deliberately
       passes a null center (see its comment) and the map must stay rendered. -->
  {#if data.view && data.location}
    <details class="card map-card" open>
      <summary><h2>Map</h2></summary>
      <ObsMap points={mapPoints} center={mapCenter} fitKey={mapFitKey} />
      <p class="legend">
        {#if focused}
          <!-- Must track the marker kind emitted above, which goes notable
               (red) when the place has a rarity — a fixed `need` dot here
               would show green beside a red pin. -->
          <span class="dot {focusedPinKind}"></span>
          focused place
        {:else}
          <span class="dot need"></span> need
          <span class="dot notable"></span> notable
          {#if mapHasSeen}<span class="dot seen"></span> seen{/if}
          {#if !searching && (data.hotspots ?? []).length > 0}<span class="dot hotspot"></span> hotspot{/if}
          <span class="dot home"></span> selected location
        {/if}
      </p>
    </details>
  {/if}

  {#if data.error}
    <details class="card" open>
      <summary><h2>Report status</h2></summary>
      <p class="muted">{data.error}</p>
    </details>
  {/if}

  <details class="card recorded-card" open>
    <summary><h2>{isViewer ? "Family list recorded sightings" : "Your recorded sightings"}</h2></summary>
    <p class="muted intro">
      First-seen life-list records, not complete checklist history, and separate
      from public totals. Recorded dates {data.recordedDateStart}–{data.recordedDateEnd}.
    </p>
    {#if recordedRows.length === 0}
      <p class="muted">No recorded sightings match these dates and the selected place and radius.</p>
    {:else}
      {#each recordedRows as row (row.speciesCode + '|' + (row.firstSeen ?? 'undated') + '|' + (row.locId ?? row.locationName ?? 'none'))}
        <RecordedSightingRow row={row} {distanceUnit} speciesHref={speciesHref} speciesAction={recordedAction} originId={recordedOrigin} />
      {/each}
    {/if}
    {#if unresolvedRecordedRows.length > 0}
      <h3>Location unavailable — not included in this area's results</h3>
      {#each unresolvedRecordedRows as row (row.speciesCode + '|' + (row.firstSeen ?? 'undated') + '|' + (row.locationName ?? 'none'))}
        <RecordedSightingRow row={row} {distanceUnit} speciesHref={speciesHref} speciesAction={recordedAction} originId={recordedOrigin} />
      {/each}
    {/if}
    {#if (data.recordedSightings ?? []).some((row) => row.undated)}
      <p class="muted">Undated records are available in the <a href="/life">Life list</a>.</p>
    {/if}
    <p class="muted"><a href="/life">See the full Life list →</a></p>
  </details>

  {#if data.view}
    <details class="card search-card" open>
      <summary><h2>Filter birds and places</h2></summary>
      <div class="search-content">
      <label class="sr-only" for="home-search"
        >Filter these birds and places</label
      >
      <input
        id="home-search"
        class="search"
        type="search"
        placeholder="Filter these birds and places…"
        bind:value={q}
      />
      {#if searching}
        <!-- While focused the bird lists show the PLACE's birds, not birds
             matching the query, so only the place count is a match count. -->
        <span class="search-count"
          >{placeHits.length}
          {placeHits.length === 1 ? "place" : "places"}{focused
            ? ""
            : ` · ${notableShown.length + listMatched.length} ${
                notableShown.length + listMatched.length === 1
                  ? "bird"
                  : "birds"
              }`}</span
        >
      {/if}
      </div>
    </details>

    <p aria-live="polite" class="sr-only">
      {#if focused}
        Showing birds reported at {focused.locName}.
      {:else if searching}
        {placeHits.length} places and {notableShown.length + listMatched.length}
        birds match {q}.
      {/if}
    </p>

    {#if focused}
      <div class="focus-bar" bind:this={focusBarEl} tabindex="-1">
        <span class="focus-chip">
          📍 {focused.locName}
        </span>
        <!-- Absence of a species here is not proof it isn't there: the
             per-species detail may still be loading, have been skipped, or
             have failed. Said where focus is visible, since the collapsed
             Places list may not be showing it. -->
        {#if needsPending}
          <span class="muted partial-note">checking all places…</span>
        {:else if enrichSkipped}
          <span class="muted partial-note">
            area-level reports (sync life list for full breakdown)
          </span>
        {:else if enrichPartial}
          <span class="muted partial-note">some locations may be missing</span>
        {/if}
        <button
          type="button"
          class="focus-clear"
          onclick={() => focusPlace(null)}
        >
          Clear place focus
        </button>
      </div>
    {/if}

    {#if searching}
      <PlaceMatches
        places={placeHits}
        query={q}
        navigationSource={page.url.pathname + page.url.search + page.url.hash}
        accountId={data.user?.id}
        focusedKey={focusKey}
        {distanceUnit}
        partial={enrichPartial}
        showSeen={list !== "need"}
        onfocusplace={(p) => focusPlace(p.key)}
      />
      <!-- Shown even while focused: the typed text deliberately survives
           focusing (§4a), so the user can retype and must still be offered the
           geocoder when nothing in range matches. Gating this on `!focused`
           made the escape hatch unreachable exactly when someone was searching
           for somewhere new. -->
      {#if placeHits.length === 0}
        <details class="card" open>
          <summary><h2>Location search</h2></summary>
          <p class="muted">
            <!-- While the per-species places are still streaming, a definitive
                 "no place matches" would be contradicted a second later by a
                 place that was simply not loaded yet. The geocode escape hatch
                 stays offered either way: blocking it during the wait is worse
                 than the wait itself for someone typing a city name. -->
            {#if needsPending}
              Checking all places in range…
            {:else if enrichSkipped}
              No place in the loaded reports matches “{q}” — the place
              breakdown stays limited until your life list is synced
            {:else}
              No place in the loaded reports matches “{q}”{enrichPartial
                ? " (and some locations may be missing)"
                : ""}
            {/if} —
            <a href={geocodeHref}>search it as a location instead →</a>
          </p>
        </details>
      {/if}
    {/if}

    <details class="card" open>
      <summary><h2>
        Notable reports — {windowPhrase(data.back)}
        <Badge kind="notable" label="Notable" />
        {#if data.view.stale}<Badge kind="stale" label="cached" />{/if}
        {#if data.view.fetchedAt}
          <span class="asof">reports as of {asOf(data.view.fetchedAt)}</span>
        {/if}
      </h2></summary>
      <p class="muted intro">
        eBird notable reports near {data.location?.label ?? "here"} —
        {windowPhrase(data.back)}.
        {#if list === "seen"}
          Species you still need are in the
          <a href={homeListHref(page.url, "need")} data-sveltekit-preload-data="tap" data-sveltekit-noscroll>Need list</a>
          with a Notable badge.
        {:else}
          Species you still need appear in Needs below with a Notable badge.
        {/if}
      </p>
      {#if data.view.notable.length === 0}
        <p class="muted">No notable reports in this window.</p>
      {:else if notableShown.length === 0}
        <p class="muted">
          {#if focused && focused.notableCodes.size > 0 && list === "seen"}
            Notable reports at {focused.locName} are needs — see the
            <a href={homeListHref(page.url, "need")} data-sveltekit-preload-data="tap" data-sveltekit-noscroll>Need list</a>.
          {:else if focused && focused.notableCodes.size > 0}
            Notable reports at {focused.locName} are in your needs list below.
          {:else if focused}
            No notable reports at {focused.locName} in the reports loaded for
            this view.
          {:else if searching}
            No notable reports match “{q}”.
          {:else}
            <!-- Every notable report this window is also one of your needs —
                 see it there instead, badged "Notable" (item 2). -->
            {#if list === "seen"}
              All notable reports in this window are needs — see the
              <a href={homeListHref(page.url, "need")} data-sveltekit-preload-data="tap" data-sveltekit-noscroll>Need list</a>.
            {:else}
              All notable reports in this window are already in your needs list
              below.
            {/if}
          {/if}
        </p>
      {/if}
      {#each notableShown as n (n.speciesCode)}
        {@const notableNearestKm = nearestDistanceKm(n)}
        <div class="obs">
          <div class="grow">
            <div class="name">
              <a class="path-focus-target" id={`home-notable-${encodeURIComponent(n.speciesCode)}`} href={speciesHref(n.speciesCode)} onclick={navigationAction(data.user?.id,{label:n.comName,originId:`home-notable-${encodeURIComponent(n.speciesCode)}`})}>{n.comName}</a>
              <Badge kind="notable" label="Notable" />
              {#if n.seen}<Badge kind="seen" label="Seen" />{:else}<Badge
                  kind="need"
                  label="Need"
                />{/if}
            </div>
            <div class="meta">
              <strong
                >{n.locationCount}
                {n.locationCount === 1 ? "location" : "locations"}</strong
              >
              ·
              <strong
                >{n.nReports > n.missingCount ? `${n.totalCount} reported ${n.totalCount === 1 ? "bird" : "birds"}` : "reported count unavailable"}</strong
              >
              · {n.nReports} report{n.nReports === 1 ? "" : "s"}
              {#if n.missingCount > 0} · {n.missingCount} report{n.missingCount === 1 ? "" : "s"} missing count{/if}
              {#if n.unconfirmedCount > 0} · {n.unconfirmedCount} unconfirmed{/if}
              {#if n.reviewUnavailableCount > 0} · {n.reviewUnavailableCount} review status unavailable{/if}
              {#if notableNearestKm != null}
                · nearest {formatDistance(
                  notableNearestKm,
                  distanceUnit,
                )}{/if}
              ·
              {n.locations.join(" · ")}
              {#if n.sources.length > 0} · source: {n.sources.join(" + ")}{/if}
              {#if data.hasGallery && n.photoCount > 0}
                · 📷 you have {n.photoCount}
                {n.photoCount === 1 ? "photo" : "photos"}{/if}
            </div>
            {#if n.places.length > 1 && !searching}
              <button
                class="places-toggle"
                onclick={() => toggleExpand(n.speciesCode)}
              >
                {expanded.has(n.speciesCode)
                  ? "▾ Hide places"
                  : `▸ Show all ${n.places.length} places`}
              </button>
            {/if}
            {#if showPlaces(n.speciesCode) && n.places.length > 0}
              <ul class="places">
                {#each n.places as pl (pl.locId ?? `${pl.lat},${pl.lng}`)}
                  <li>
                    <span class="pl-name">{pl.locName}</span>
                    <span class="pl-actions">
                      {@render cardFocus(pl)}
                      <MapLink
                        lat={pl.lat}
                        lng={pl.lng}
                        name={pl.locName}
                        googlePlaceId={pl.googlePlaceId}
                        subId={pl.subId}
                      />
                    </span>
                    <span class="pl-meta"
                      >{#if pl.distanceKm != null}{formatDistance(
                          pl.distanceKm,
                          distanceUnit,
                        )} ·
                      {/if}{pl.nReports}
                      {pl.nReports === 1 ? "report" : "reports"} ·
                      {pl.nReports > pl.missingCount ? `${pl.totalCount} reported ${pl.totalCount === 1 ? "bird" : "birds"}` : "reported count unavailable"}{#if pl.missingCount > 0} · {pl.missingCount} missing count{/if}{#if pl.unconfirmedCount > 0} · {pl.unconfirmedCount} unconfirmed{/if}{#if pl.reviewUnavailableCount > 0} · {pl.reviewUnavailableCount} review status unavailable{/if} ·
                      {pl.lastObsDt}</span
                    >
                  </li>
                {/each}
              </ul>
            {:else}
              <span class="pl-actions">
                {#if n.places.length === 1}{@render cardFocus(n.places[0])}{/if}
                <MapLink
                  lat={n.lastLat}
                  lng={n.lastLng}
                  name={n.locations[0] ?? n.comName}
                  googlePlaceId={n.googlePlaceId}
                  subId={n.lastSubId}
                />
              </span>
            {/if}
          </div>
          <div class="right">
            <div class="dist">{n.locationCount} ×</div>
            <div class="when">{n.lastObsDt}</div>
          </div>
        </div>
      {/each}
    </details>

    <details class="card" open>
      <summary><h2>
          {#if focused}
            {listMatched.length}
            {listNoun(listMatched.length)} at {focused.locName} — {windowPhrase(
              data.back,
            )}
          {:else}
            {listAll.length} {listNoun(listAll.length)} reported here — {windowPhrase(data.back)}
          {/if}
          {#if data.view.stale}<Badge kind="stale" label="cached" />{/if}
          {#if data.view.fetchedAt}
            <span class="asof">as of {asOf(data.view.fetchedAt)}</span>
          {/if}
        </h2></summary>
      <!-- Plain links, like the Field Guide's scope pills: they work without
           JavaScript, and with it they are a client-side navigation that the
           loader ignores (`list` is untracked), so no eBird call is made.
           Tap-only preload keeps a hover from starting Home's streamed work. -->
      <nav class="list-scope" aria-label="Reported species: All, Need or Seen">
        {#each HOME_LISTS as l (l)}
          <a
            id={`home-list-${l}`}
            class:current={list === l}
            href={homeListHref(page.url, l)}
            aria-current={list === l ? "true" : undefined}
            title={HOME_LIST_MEANING[l]}
            data-sveltekit-preload-data="tap"
            data-sveltekit-noscroll
            data-sveltekit-keepfocus
            ><span class="list-mark" aria-hidden="true"
              >{list === l ? "●" : "○"}</span
            >{HOME_LIST_LABEL[l]} <span class="list-count">{listCounts[l]}</span></a
          >
        {/each}
      </nav>
      <div class="needs-head">
        {#if listAll.length > 1}
          <label class="sort-control">
            <span>Sort</span>
            {#if list === "need"}
              <select bind:value={needsSort}>
                <option value="activity">Activity</option>
                <option value="nearest">Nearest</option>
              </select>
            {:else}
              <select bind:value={reportSort}>
                <option value="latest">Latest report</option>
                <option value="nearest">Nearest</option>
              </select>
            {/if}
          </label>
        {/if}
      </div>
      <!-- Mutually exclusive: a never-synced account satisfies BOTH conditions
           (no sync timestamp, and an empty list), and rendering both notes
           would say two different things about the same state. Never-synced
           wins, because it is the actionable one. -->
      {#if list === "seen" && (!data.lifeListSyncedAt || data.seenCount === 0)}
        <p class="muted">
          {#if !data.lifeListSyncedAt}
            {#if isViewer}
              Life list not synced, so no species can show as seen.
            {:else}
              Your life list is not synced yet, so no species can show as seen.
              <a href="/settings">Sync it in Settings →</a>
            {/if}
          {:else}
            Your life list is empty, so no species can show as seen.
            {#if !isViewer}Sync it in <a href="/settings">Settings</a>.{/if}
          {/if}
        </p>
      {:else if list === "seen"}
        <!-- Nothing to add: seen rows never wait on the needs' place details. -->
      {:else if !data.lifeListSyncedAt}
        <p class="muted">
          {#if isViewer}
            Life list not synced. Showing area-level needs.
          {:else}
            Your life list is not synced yet, so every species counts as a need
            and place breakdowns stay area-level.
            <a href="/settings">Sync it in Settings →</a>
          {/if}
        </p>
      {:else if data.seenCount === 0}
        <p class="muted">
          Your life list is empty, so every species counts as a need.
          {#if !isViewer}Sync it in <a href="/settings">Settings</a>.{/if}
        </p>
      {/if}
      <!-- A separate chain, not another `:else if` on the life-list one: a
           synced account with an empty list would otherwise hide a failed
           enrichment behind the empty-list note (CODEX1 P3-1) — masking an
           error with an unrelated explanation. -->
      {#if list !== "need" && seenAll.length > 0}
        <p class="muted">
          Seen species show only their latest report here.
        </p>
      {/if}
      {#if list === "seen"}
        <!-- The enrichment notes below describe the needs' place details,
             which no Seen row uses. -->
      {:else if enrichError}
        <!-- Honest about scope: the needs themselves are real (they come from
             the area feed); only the per-place detail is missing. -->
        <p class="muted">{enrichError} Place details are unavailable.</p>
      {:else if enrichNoneLanded}
        <p class="muted">
          Place details couldn't be loaded for these species — the birds and
          dates below are from the area reports.
        </p>
      {:else if enrichPartial && !needsPending}
        <p class="muted">
          Some place details could not be loaded. All species from the area
          reports remain in the results, along with details already received.
          Reload to try the remaining place details.
        </p>
      {/if}
      {#if enrichStale && list !== "seen"}
        <p class="muted">
          Place details for some species came from cached reports.
        </p>
      {/if}
      {#if (searching || focused) && listMatched.length === 0}
        <p class="muted">
          {#if focused}
            {#if list === "all"}
              No species were reported at {focused.locName} in the reports
              loaded for this view.
            {:else}
              None of your {listNoun(2)} were reported at {focused.locName} in
              the reports loaded for this view.
            {/if}
          {:else}
            No {listNoun(2)} match “{q}”.
          {/if}
        </p>
      {:else if !searching && listCounts.all === 0}
        <p class="muted" id="home-quiet-area">{quietAreaText}</p>
      {:else if list === "seen" && listAll.length === 0 && data.lifeListSyncedAt && data.seenCount > 0}
        <p class="muted">
          No species on your life list were reported here in this window.
        </p>
      {/if}
      {#each listShown as n (n.speciesCode)}
        {@const nearestKm = nearestDistanceKm(n)}
        {@const rowKm = n.enriched ? (nearestKm ?? n.distanceKm) : n.distanceKm}
        <div class="obs">
          <div class="grow">
            <div class="name">
              <a class="path-focus-target" id={`home-needs-${encodeURIComponent(n.speciesCode)}`} href={speciesHref(n.speciesCode)} onclick={navigationAction(data.user?.id,{label:n.comName,originId:`home-needs-${encodeURIComponent(n.speciesCode)}`})}>{n.comName}</a>
              {#if seenCodes.has(n.speciesCode)}<Badge
                  kind="seen"
                  label="Seen"
                />{:else}<Badge kind="need" label="Need" />{/if}
              {#if allNotableCodes.has(n.speciesCode)}<Badge
                  kind="notable"
                  label="Notable"
                />{/if}
            </div>
            <!-- The counts are claimed only for enriched rows (td-d561a8 §1d).
                 The area feed carries ONE row per species, so before the
                 per-species detail lands "3 locations · 9 birds · 4 reports"
                 would be "1 · n · 1" for every bird on the page — a precise
                 number that corrects itself upward seconds later. Until then
                 the row shows what the feed does support: where the latest
                 report was, and how far away it was. "nearest" likewise means
                 the nearest of the known places, so it waits for them. -->
            <div class="meta">
              {#if n.enriched}
                <strong
                  >{n.locationCount}
                  {n.locationCount === 1 ? "location" : "locations"}</strong
                >
                ·
                <strong
                  >{n.nReports > n.missingCount ? `${n.totalCount} reported ${n.totalCount === 1 ? "bird" : "birds"}` : "reported count unavailable"}</strong
                >
                · {n.nReports} report{n.nReports === 1 ? "" : "s"}
                {#if n.missingCount > 0} · {n.missingCount} report{n.missingCount === 1 ? "" : "s"} missing count{/if}
                {#if n.unconfirmedCount > 0} · {n.unconfirmedCount} unconfirmed{/if}
                {#if n.reviewUnavailableCount > 0} · {n.reviewUnavailableCount} review status unavailable{/if}
                {#if nearestKm != null}
                  · nearest {formatDistance(nearestKm, distanceUnit)}{/if}
                ·
                {n.locations.join(" · ")}
                {#if n.sources.length > 0} · source: {n.sources.join(" + ")}{/if}
              {:else}
                {n.locations.join(" · ")}
                {#if n.distanceKm != null}
                  · last report {formatDistance(
                    n.distanceKm,
                    distanceUnit,
                  )}{/if}
              {/if}
              {#if data.hasGallery && n.photoCount === 0}
                · 📷 no photo yet{/if}
            </div>
            {#if n.places.length > 1 && !searching}
              <button
                class="places-toggle"
                onclick={() => toggleExpand(n.speciesCode)}
              >
                {expanded.has(n.speciesCode)
                  ? "▾ Hide places"
                  : `▸ Show all ${n.places.length} places`}
              </button>
            {/if}
            {#if showPlaces(n.speciesCode) && n.places.length > 0}
              <ul class="places">
                {#each n.places as pl (pl.locId ?? `${pl.lat},${pl.lng}`)}
                  <li>
                    <span class="pl-name">{pl.locName}</span>
                    <span class="pl-actions">
                      {@render cardFocus(pl)}
                      <MapLink
                        lat={pl.lat}
                        lng={pl.lng}
                        name={pl.locName}
                        googlePlaceId={pl.googlePlaceId}
                        subId={pl.subId}
                      />
                    </span>
                    <span class="pl-meta"
                      >{#if pl.distanceKm != null}{formatDistance(
                          pl.distanceKm,
                          distanceUnit,
                        )} ·
                      {/if}{pl.nReports}
                      {pl.nReports === 1 ? "report" : "reports"} ·
                      {pl.nReports > pl.missingCount ? `${pl.totalCount} reported ${pl.totalCount === 1 ? "bird" : "birds"}` : "reported count unavailable"}{#if pl.missingCount > 0} · {pl.missingCount} missing count{/if}{#if pl.unconfirmedCount > 0} · {pl.unconfirmedCount} unconfirmed{/if}{#if pl.reviewUnavailableCount > 0} · {pl.reviewUnavailableCount} review status unavailable{/if} ·
                      {pl.lastObsDt}</span
                    >
                  </li>
                {/each}
              </ul>
            {:else}
              <span class="pl-actions">
                {#if n.places.length === 1}{@render cardFocus(n.places[0])}{/if}
                <MapLink
                  lat={n.lastLat}
                  lng={n.lastLng}
                  name={n.locations[0] ?? n.comName}
                  googlePlaceId={n.googlePlaceId}
                  subId={n.lastSubId}
                />
              </span>
            {/if}
          </div>
          <div class="right">
            <!-- One distance per row, whatever the sort. This used to switch
                 between `nearestDistanceKm` and `distanceKm` with the sort
                 control, so the same bird showed two different numbers — both
                 read as "nearest" beside the meta line. Enriched rows show the
                 nearest known place; un-enriched rows show the one report the
                 area feed carries, labelled as such in the meta. -->
            {#if rowKm != null}<div
                class="dist"
                title={n.enriched
                  ? "Nearest place this bird was reported"
                  : "Distance to the latest area report"}
              >
                {formatDistance(rowKm, distanceUnit)}
              </div>{/if}
            <div class="when">{n.lastObsDt}</div>
          </div>
        </div>
      {/each}
      <!-- `listShown` already returns everything while focused, so without
           `!focused` this button can appear and then do nothing. -->
      {#if !searching && !focused && listMatched.length > NEEDS_PREVIEW}
        <button class="more" onclick={() => (showAllNeeds = !showAllNeeds)}>
          {showAllNeeds
            ? "Show fewer"
            : `Show all ${listMatched.length} ${listNoun(listMatched.length)}`}
        </button>
      {/if}
    </details>

    <BestPlaces
      places={data.view.bestPlaces}
      title="Best places (area-feed preview)"
      {distanceUnit}
      accountId={data.user?.id}
      sourceHref={page.url.pathname + page.url.search + page.url.hash}
      sourceLabel="Home"
    />
  {/if}

  {#if data.location}
      <HotspotComparison
        filters={{ lat: data.location.lat, lng: data.location.lng, radiusKm: data.dist, daysBack: data.back, seenStatus: "all", rareOnly: false, anchorLabel: data.location.label }}
        lens={list}
        lensHref={(l) => homeListHref(page.url, l)}
        {distanceUnit}
        accountId={data.user?.id}
        sourceHref={page.url.pathname + page.url.search + page.url.hash}
        sourceLabel="Home"
      />
  {/if}

  <p class="attribution">
    Data from <a href="https://ebird.org" target="_blank" rel="noopener"
      >eBird.org</a
    >
  </p>
</div>

<style>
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
  .sub,
  .muted {
    color: var(--muted);
    font-size: 0.89rem;
  }
  .intro {
    margin-bottom: 8px;
  }
  .loc {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    margin-top: 10px;
  }
  .loc-text {
    font-weight: 600;
    margin: 0;
  }
  /* A real control, not an inline link: >=48px tall per the tap-target rule,
	   and allowed to wrap onto its own row on a narrow phone. */
  .reset-home {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 48px;
    padding: 8px 16px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--card);
    color: var(--accent);
    font-size: 0.83rem;
    font-weight: 600;
    text-decoration: none;
    white-space: nowrap;
  }
  .reset-home:hover {
    background: var(--bg);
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
    margin: 0;
  }
  .card > summary {
    display: flex;
    align-items: center;
    min-height: 48px;
    cursor: pointer;
    list-style: none;
  }
  .card > summary::-webkit-details-marker {
    display: none;
  }
  .card > summary::after {
    content: "▾";
    margin-left: auto;
    color: var(--muted);
  }
  .card:not([open]) > summary::after {
    content: "▸";
  }
  .card[open] > summary {
    margin-bottom: 10px;
  }
  /* Item 5: a single compact strip rather than a full card of `.obs` rows, so
     it reads at a glance and does not push the Needs card below the fold on a
     mobile screen. */
  .glance {
    padding: 12px 16px;
  }
  .glance-content {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 24px;
    align-items: baseline;
  }
  .glance-item {
    display: flex;
    align-items: baseline;
    gap: 6px;
    white-space: nowrap;
  }
  .glance-label {
    color: var(--muted);
    font-size: 0.78rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .glance-label a {
    color: inherit;
  }
  .glance-value {
    font-weight: 700;
    font-size: 0.95rem;
  }
  /* td-b52a90 (GROK 320px): the Sync value can carry a badge; let it wrap
     inside the row instead of overflowing the page. */
  .glance-sync {
    white-space: normal;
    flex-wrap: wrap;
    min-width: 0;
  }
  .map-card {
    padding: 8px;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    font-size: 0.78rem;
    color: var(--muted);
    padding: 8px 4px 2px;
  }
  .dot {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    margin-right: 3px;
    vertical-align: middle;
  }
  .dot.need {
    background: #0a5c43;
  }
  .dot.notable {
    background: #842029;
  }
  .dot.home {
    background: #084298;
  }
  .dot.seen {
    background: #41464b;
  }
  /* Matches ObsMap's hotspot pin. */
  .dot.hotspot {
    background: #b45309;
  }
  /* Same pills as the Field Guide's All / Need / Seen scope (species page). */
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
  .needs-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px 12px;
    margin-bottom: 10px;
  }
  .sort-control {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--muted);
    white-space: nowrap;
  }
  .sort-control select {
    font-size: 16px;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: flex-end;
  }
  .filters label,
  .unit-control {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--muted);
  }
  .filters .grow-field {
    flex: 1;
    min-width: 220px;
  }
  .filters input {
    min-height: 48px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--card);
    color: var(--text);
  }
  .filters .grow-field input {
    width: 100%;
  }
  .place-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .place-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .filters .place-row input {
    flex: 1;
    width: auto;
    min-width: 200px;
  }
  .picker-wrap {
    margin-top: 12px;
  }
  .picker-wrap h3 {
    margin: 0 0 6px;
    font-size: 1.05rem;
    /* The heading is the programmatic scroll target, so it owns the
       fixed-navigation clearance. */
    scroll-margin-top: calc(var(--nav-h) + 16px);
  }
  .picker-wrap > .muted {
    margin: 0 0 10px;
  }
  .picker-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 10px;
  }
  .picker-actions button {
    min-height: 48px;
    padding: 10px 20px;
    border-radius: 8px;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
    text-align: left;
  }
  .picker-actions button:disabled {
    opacity: 0.5;
  }
  .filters button.secondary,
  .picker-actions button.secondary {
    background: var(--card);
    color: var(--accent);
  }
  .filters button {
    min-height: 48px;
    padding: 10px 20px;
    border-radius: 8px;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .focus-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    margin-bottom: 12px;
  }
  .focus-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 48px;
    padding: 8px 16px;
    border: 1px solid var(--accent);
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 700;
  }
  .partial-note {
    font-size: 0.83rem;
  }
  .focus-bar:focus {
    outline: none;
  }
  .focus-bar:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
    border-radius: 8px;
  }
  /* Focus joins the Map / Directions / checklist links in ONE wrapping row:
     MapLink's own span becomes `contents`, so its links flow beside the
     button instead of wrapping as a block onto a new line (td-2eca50). */
  .pl-actions {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    max-width: 100%;
    gap: 0 14px;
    margin-top: 4px;
    font-size: 0.8rem;
    font-weight: 600;
  }
  .pl-actions :global(.maplink) {
    display: contents;
  }
  /* Same weight and tap height as the MapLink links it sits beside. */
  .card-focus {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    margin: 0;
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: 0.8rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  @media (hover: hover) {
    .card-focus:hover {
      text-decoration: underline;
    }
  }
  .focus-clear {
    display: inline-flex;
    align-items: center;
    min-height: 48px;
    padding: 8px 16px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--card);
    color: var(--text);
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .search-card {
    display: block;
  }
  .search-content {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .search {
    flex: 1;
    min-width: 0;
    /* cs.md:82 — >=48px tap targets. Was 44px. */
    min-height: 48px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--card);
    color: var(--text);
    font-size: 16px;
  }
  .search-count {
    color: var(--muted);
    font-size: 0.83rem;
    font-weight: 600;
    white-space: nowrap;
  }
  .places-toggle {
    margin-top: 4px;
    padding: 2px 0;
    min-height: 48px;
    background: none;
    border: none;
    color: var(--accent);
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
  }
  .places {
    list-style: none;
    margin: 6px 0 2px;
    padding: 8px 0 2px 10px;
    border-left: 2px solid var(--accent-soft);
  }
  .places li {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 3px 0;
    font-size: 0.83rem;
  }
  .pl-name {
    font-weight: 600;
  }
  .pl-meta {
    color: var(--muted);
    font-size: 0.78rem;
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
    font-weight: 700;
  }
  .name a {
    color: var(--text);
    text-decoration: none;
  }
  .name a:hover {
    text-decoration: underline;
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
  .more {
    margin-top: 12px;
    min-height: 48px;
    padding: 10px 20px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    font-weight: 600;
  }
  .more:hover {
    background: var(--bg);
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
  .asof {
    color: var(--muted);
    font-size: 0.78rem;
    font-weight: 400;
  }
</style>
