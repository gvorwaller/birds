# Latest reports from every stored report, with a lookback choice (plan, CC)

Owner request (2026-11-28). The "Latest reports" list on a species card
(Forecast → Species, a Norwegian or Swedish county) only covers the last 14
days with reports, because it reads `external_recent_reports`, a
14-day copy the connectors build in memory. Every report of the load window
is already stored in `external_records` (td-769300). The owner's decisions:

1. **Drop the 14-day table.** It duplicates `external_records`. Latest reports
   reads `external_records`.
2. **Give the card a choice like the home page's "Window" select:**
   "10 newest" (default), then Last 14, 30, 60 and 90 days.
3. **List blurred or protected reports too (option A).** Show what is already
   stored: date, count and municipality, with no link and no map point. The
   Sweden connector's privacy cut ([C1-5], td-99eebf) stays exactly as it is.
4. **Cap the list at 50 rows.** A count line says how many reports fell in the window.
5. **Deploy in two releases.** Release 1 stops reading and writing the table.
   Release 2 drops it.

## Prod facts (read-only, 2026-11-28)

**Rows stored:**

| Region | `external_records` | No link (Sweden's restricted rows) | No link, last 60 days |
|---|---|---|---|
| SE-AB | 558,274 | 880 | 60 |
| SE-F | 177,618 | 136 | 25 |
| NO-03 | 82,356 | 0 | 0 |
| NO-18 | 151,044 | 0 | 0 |

- In Sweden, a row with no link is exactly a row the connector restricted (`isPrecise` false).
- Every Norwegian row has a link. Artskart blurs sensitive reports upstream, so they come with a coarse location.

**Sizes:**
- `external_recent_reports`: about 10 MB.
- `external_records`: 826 MB.
- `external_records_taxon_idx`: 16 MB.
- `external_records_place_idx`: 18 MB.

**Latest-reports query on `external_records`**, for the busiest species (Blackbird `eurbla` in SE-AB, 12,709 reports):
- "10 newest", no date bound: 58 ms warm, 135 ms cold.
- 90-day window with a count and 50 rows: 125 ms cold.
- Mallard in SE-AB over 60 days: 48 ms cold.
- Plan: `external_taxa_species_idx` → `external_records_taxon_idx`, filter `region_code`, top-N sort.

**Parity (CODEX1 plan review F6), checked on prod.** All 12,217 rows of `external_recent_reports` were compared with their row in `external_records`, joined on source, region and record id:

| Region | Recent rows | Missing in records | Taxon/place/date differs | Species differs | Point/count/link differs | `COALESCE(r.locality, p.name)` differs |
|---|---|---|---|---|---|---|
| SE-AB | 7,752 | 0 | 0 | 0 | 0 | 0 |
| SE-F | 2,714 | 0 | 0 | 0 | 0 | 0 |
| NO-03 | 835 | 0 | 0 | 0 | 0 | 0 |
| NO-18 | 916 | 0 | 0 | 0 | 0 | 0 |

- Every published load today is records-capable, so cutover needs no reload.

**Records coverage, independent of recent rows (CODEX1 round 7 F2).** Checked on prod for each published load:

| Region | Published load | Region-level month reports | Records in window | Record rows from that load only |
|---|---|---|---|---|
| SE-AB | 3821170a… | 535,696 | 537,056 | yes |
| SE-F | bc0d52d8… | 170,201 | 170,746 | yes |
| NO-03 | 09266201… | 80,266 | 80,394 | yes |
| NO-18 | 120e971d… | 148,664 | 148,890 | yes |

Records in the window are always at least the month total. The difference is taxa that `taxon_month` leaves out.

**Per species and month (CODEX1 round 9 F1), the rule the gate uses.** For every region-level `(upstream_taxon_id, canonical_name, month)` cell, the records in the window must be at least its `taxon_month.reports`. On prod:

| Region | Cells | Short cells |
|---|---|---|
| SE-AB | 2,334 | 0 |
| SE-F | 2,013 | 0 |
| NO-03 | 1,662 | 0 |
| NO-18 | 2,228 | 0 |

**Cutover gate (read-only on prod):**
1. **Before deploy:** record each county's published load id, then run both checks against it: the recent-vs-records parity above, and per-cell coverage (the table above, scoped to that load's records).
2. **After deploy, once PM2 has reloaded:** every published county is re-checked in one read snapshot (CODEX1 rounds 8 F2, 43 F1). Rechecking only the counties whose load id changed isn't enough, because a publish for county B updates the source-wide taxon ranks, which also shift county A's matches.
   - For each county: coverage, using current published ranks, and the generalized count.
   - Parity only for recent rows whose `load_id` is that county's current load. Release 1 keeps earlier loads' recent rows on purpose.
   - A changed load with equal counts but one differing field still fails.
   - **The report states observed facts, and separates reclassification from lost records (CODEX1 rounds 43 F1, 44 F1).** For example: "A's records are present. The pair is now OTHER. {county C}'s load last published it."
     - No load is named as the cause. `upsertTaxa` overwrites `external_taxa.load_id` even for an identical rank (`lifecycle.ts:773–781`), and a finish clears its staging (`:914`), so there's no evidence of which load made the change.
     - A record actually missing is reported on its own line.
   - Test: the two-county fixture, extended with a third county C that republishes the same OTHER rank after B. Only B's and C's load ids change. The report still includes A, credits neither B nor C with the change, and still reports any missing record separately.
3. **Pin safety, both before and after (CODEX1 round 12 F1).** Both checks also require 0 recent rows with `generalized = true` for the checked load.
   - The old reader hid such a row's point, and the new one would show it.
   - The only producers write the literal `false` (`aggregate.ts:373`), so on prod today that is 0 of 12,217.
   - **Safe by construction while it's checked (CODEX1 round 13 F1).** Migration 0106 adds `external_loads.pins_checked boolean NOT NULL DEFAULT false`. In the same statement it sets the column true for every `done` load whose recent rows include no `generalized = true` row.
     - Release 1's finish sets it true on each load it publishes, since a release-1 load has no recent rows.
     - The new reader shows a map point and "Add to trip" only when the county's published load has `pins_checked`.
     - **Otherwise, every row of that card (CODEX1 round 14 F3):**
       - `lat` and `lon` are set to null in the serialized route data
       - it gets no "Add to trip"
       - its map link searches only for the municipality, or else the county. It never uses `whereText`, which includes the sighting's locality and could point the map at a specific site (`ExternalSpeciesCard.svelte:64–70, 170–175`).
       - Its locality text stays, as on today's card.
     - Test: a linked fixture whose locality and municipality differ. It asserts the actual map href, no "Add to trip", and null coordinates in the route data.
     - A load the old app publishes after 0106, during the handoff, keeps the default `false`. Its card shows no exact points until the county's next release-1 load replaces it, with no prod repair and no waiting for approval.
     - The after-reload check lists any such load to the owner.
     - Tests:
       - an unchecked published load: no row gets a point
       - a checked one: points as today
       - 0106's backfill: true without generalized rows, false with one
4. A county that fails any check is reported to the owner. A production reload happens only with the owner's go.
5. **No load running at deploy time (CODEX1 round 12 F2).** Right before deploying, a read-only check confirms that no load is `leased` or `staging`. If one is, I wait for it to finish.
6. **Loads that cross the reload are followed to their outcome (CODEX1 round 13 F2).** Automatic admission could start one in the minutes between step 5 and the reload.
   - **Baseline (CODEX1 rounds 15 F1, 29 F1):** one read snapshot captures every visible load id with its status, terminal ones included. It is the same snapshot as the step-5 no-running-load check.
     - It is taken and saved before `deploy-to-DO.sh` is invoked. The script builds, migrates and reloads in one remote command with no pause (`:95–102, 113–136`), so there is no "just before the reload" moment to hit.
     - Loads admitted during the build then fall into the set difference.
     - Test: a load absent from the baseline and already `failed` at reconciliation is followed, and its failure reaches the report. Timestamps aren't used: an insert begun before the snapshot carries its transaction-start `created_at` (`0092_external_sources.sql:97–100`).
   - **Reconciling (CODEX1 rounds 14 F1, 15 F2)** waits until every old process has exited, confirmed by PM2 restart times or pids:
     - the old app
     - both old connectors
     - the old `birds-worker`, which queues automatic loads in its own transaction (`refresh.ts:386–398`, `ecosystem.config.cjs:66`)
   - Then one snapshot is taken, and the set to follow is:
     - the ids that were non-terminal in the baseline
     - every id visible now that was absent from the baseline. That catches a queue transaction still open at the baseline. Older terminal loads stay out, because they are in the baseline.
   - Test, with two connections: an insert that straddles the baseline is still `queued` on the first reconciliation and is followed. A terminal load from before is not.
   - After that, each one is followed until it is `done`, `superseded` or `failed`.
     - **`superseded` counts as a completed publication (CODEX1 round 14 F2).** A later load for the same county can replace it before the next look (`lifecycle.ts:820–821, 893–901`). Its stored result is reported.
     - Covered: the first post-reload look already sees `superseded`.
     - **A load can stay `queued` indefinitely (CODEX1 round 16 F1).** Manual admission doesn't require a live connector (`lifecycle.ts:260–283`). Revoking the last token leaves the queued row in place (`admin.ts:498–502`). And the stuck-queue sweep handles only `origin = 'auto'` (`refresh.ts:282–296`).
       - So the report never waits on it. It is reported while still queued, with its blocker, e.g. "no usable connector for this source".
       - It stays in the follow-set, recorded in the td.
       - **The saved ids are re-read on their own schedule (CODEX1 round 17 F1):** at every later session check-in on this work, and before release 2, whether or not a connector has checked in. A queued load can end without one:
         - closing a county fails its queued manual load at once (`admin.ts:487–492`)
         - the worker can fail a queued automatic load while its connector is offline (`refresh.ts:279–305`).
       - The owner gets the terminal status and its stored reason.
       - Covered: a county closed before any check-in shows the load as `failed`, with the close as the reason.
       - Covered: a queued load for a source with no usable token is reported, with the load itself left unchanged.
     - It can still be `staging` at the first look, and fail later when its lease expires.
     - Or it can be re-queued under the same id. `expireLeases` / `clearStaging` then delete its receipts, and a new claim raises its attempt (`lifecycle.ts:230–235, 375–400, 467–475`), so it may finish under release 1.
   - The outcome of each is reported to the owner, with the recovery path for a failure (see contract.ts below).
   - The captured ids are kept in the td. Release 2's residue check uses them, because orphan `external_stage_recent` rows can belong to a load that later finished `done`.

**Observers (F5).** The largest party stored is 16 names (Sweden), and no record reaches the 50-name cap in `aggregate.ts:305`.
- A stored party of exactly 50 may be complete or may have been cut, since `aggregate.ts:305` keeps the first 50 names. See Observer below for how that is worded.

**Load anchors:** `source_snapshot.through` is the day each load read through.
- SE-AB: 2026-11-28
- SE-F, NO-03, NO-18: 2026-11-27

The lookback counts back from that day, not from today. A county that hasn't been reloaded in a while still shows its last N days.

## What the card shows

**The control.**
- A "Window" select heads the Latest reports block, with the same markup and labels as the home page:
  - 10 newest
  - Last 14 days
  - Last 30 days
  - Last 60 days
  - Last 90 days
- The choice is kept in the page address as `?latest=14|30|60|90`. "10 newest" is the default.
  - Links the page builds leave the parameter out.
  - `latest=newest`, which is what the no-JS select submits for its default option, parses to the same thing (CODEX1 round 2 F5).
  - **Every page-built link writes the parsed choice, never the raw value (CODEX1 round 19 F2).** For the default or an invalid value it deletes `latest`; otherwise it keeps the number. This includes `externalMonthHref` (`+page.svelte:168–171`) and `chooseCountry` (`:40–46`), which copy the raw query today.
  - Covered: a month link built from `latest=newest` has no `latest`, one built from `latest=bogus` has none either, and `latest=60` is kept.
  - **Return links (CODEX1 round 20 F1).** The page's own source URL is built once, with the parsed choice, keeping every other parameter and the hash. The ranked and low-sample hotspot return links (`+page.svelte:818, 856`, through `withReturnTo`) and the `PathNavigation` href (`:245`) all use it, not raw `page.url.search`.
    - Covered: the decoded return URL for `newest`, `bogus` and `60`.
  - **Forecast tabs (CODEX1 round 21 F1).** `ForecastTabs` is passed the normalized query (`+page.svelte:249`) instead of raw `page.url.search`. When it builds the Species tab link from a remembered search (`ForecastTabs.svelte:57, 117–125`), it normalizes `latest` the same way.
    - Covered: the active tab, and the Species tab seen from Hotspots & data, for `newest`, `bogus` and `60`.
  - **Search restoration (CODEX1 round 21 F2).** `restoreDecision` (`forecast-restore.ts:32–41`, called from `ForecastTabs.svelte:105–109`) merges only `month` and `dist` today.
    - **Only for Species (CODEX1 rounds 26 F3, 27 F2).** The same function serves Area too (`ForecastTabs.svelte:99–109`), so the merge and the normalization take the mode and touch `latest` only for Species.
    - For Area, `latest` is deleted from the final restore target, because a saved Area URL may already hold it (`ForecastTabs.svelte:47–57`).
    - Covered as a pair:
      - a live Area URL with only `?latest=60` and a remembered Area place restores with no `latest`
      - a saved Area `place=Oslo&latest=60` on a bare `/forecast` arrival restores with no `latest`
      - the Species equivalents keep 60.
    - **The Area tab href too (CODEX1 round 28 F2).** `searchHref` (`ForecastTabs.svelte:117–125`) builds the Area tab link straight from a saved search. A click then lands with `place` already set, so restoration is skipped (`forecast-restore.ts:34–35`). So `searchHref` deletes `latest` from every Area target.
      - Covered: the actual Area href shown from Hotspots & data, with a saved `place=Oslo&latest=60`, has no `latest`, and the paired Species href keeps 60.
    - For Species, it merges an explicit `latest` from the live URL over the saved search:
    - a numeric value replaces the saved one
    - an explicit default or invalid value deletes the saved one
    - a URL with no `latest` keeps the remembered choice.
    - Covered: all three, each against a saved `species=eurbla&latest=60&month=11`.
    - **The final restore target is normalized too (CODEX1 round 22 F2),** after the live or saved value is chosen. A saved raw `latest=bogus` or `latest=newest` (`ForecastTabs.svelte:47–57`) is then dropped from the `goto` target (`:88, 105–109`).
    - Covered: a saved `species=eurbla&latest=bogus&month=11` and a saved `latest=newest`, each with no `latest` in the live URL.
- Changing the choice navigates with `goto(…, { keepFocus: true, noScroll: true })`, the same way `monthHref` and `chooseCountry` keep every other parameter. So Back and shared links keep it.
- **The page's own GET forms rebuild the query (CODEX1 F10).** The month picker and View, at `forecast/species/+page.svelte:271–321` and `:522–530`, would drop `latest`, so each gets a hidden `latest` input when one is set.
- **The card's Reload form (CODEX1 round 31 F1).** It posts to `?/queueExternalLoad` (`ExternalSpeciesCard.svelte:214–219`). Without JS, that resolves to `/forecast/species?/queueExternalLoad` and drops the whole search. The action returns form data without redirecting (`queue-action.ts:29–37`), and the loader needs `species` and `region` (`+page.server.ts:240–249`), so the card would disappear.
  - **One helper for every same-page POST (CODEX1 rounds 31 F1, 32 F1–F2).** `contentSearch()` returns the page's normalized parameters, with every action selector (a key starting with `/`) removed. `actionHref(name)` is `?{contentSearch}&/{name}`, so it adds exactly one selector. SvelteKit dispatches on the first slash-prefixed key (`@sveltejs/kit` `actions.js:235–243`).
    - The forms that use `actionHref`: the card's Reload, and the page's own `?/loadState` (Refresh data, `+page.svelte:423, 465`), `?/analyzeCounties` (`:579`) and `?/loadHotspots` (`:771`) forms. Without JS, each of them dropped the search and with it the card.
    - Every content URL and GET hidden field (navigation links, return links, the Window form) is built from `contentSearch()`, so an action marker left in the address after a no-JS POST never spreads.
  - Covered with JS disabled, on owned fixtures or a mocked queue:
    - Reload from `region=SE-AB&month=11&latest=60` comes back to the same card, with 60 days selected, the month kept and the action's feedback shown.
    - **On the POST response itself (CODEX1 round 33 F2),** with an owned fixture that has a selected child `county` and a ranked hotspot. The return links exist only in that block (`+page.server.ts:405–428`, `+page.svelte:736, 818, 856`). The hotspot return link is present, and its decoded `returnTo` keeps the content parameters with no action selector.
    - Then changing the Window gives a GET URL and a return link that carry the content parameters and no action selector.
    - Refresh data from the same URL keeps the species, region, month and Window, and shows its feedback.
- **The same-page links (CODEX1 round 2 F5)** also carry the parsed choice:
  - the change-species and search-result links, built from `pageState` (`+page.svelte:132–139`, `:352`, `forecast-species-links.ts:15–29`)
  - `countyHref` (`+page.svelte:142–154`)
  - the country summary's county links, `ExternalSpeciesSummary.svelte:26–27, 44` (CODEX1 round 6 F3). They get the choice from `forecast/species/+page.svelte:508–515`. The species-detail caller keeps its default.
  - Round trip tested: choose 60 days in a Swedish county, View all Sweden, follow a county link, and 60 days is still chosen.
- **Markup (AGY4 F4).**
  - The select sits in its own small GET form, inside `<label><span>Window</span><select name="latest">…</select></label>`, as on the home page (`+page.svelte:776–785`). It has no fixed id, so several source cards never duplicate one.
  - The form has hidden inputs for the page's current parameters except `latest`.
  - Without JS it shows `<noscript><button type="submit" class="secondary">Show</button></noscript>`, the county reports page's pattern (`reports/[source]/[region]/+page.svelte:196`). It doesn't hide a button after hydration, which would shift the layout.
  - The GET form's action ends in `#ext-reports-{source id}`, so a no-JS submit lands on the card.
  - `<h3>Latest reports</h3>` and the form share a wrapping flex row, which wraps at 320 and 390 px.
  - The card's bare `form { margin-top: 12px }` rule (`ExternalSpeciesCard.svelte:330`) is scoped, so it doesn't push the new form.
  - The select and the button keep `min-height: 48px` and `font-size: 16px` (agent guide `:215–216`), so iOS Safari doesn't zoom.
  - The Latest caption has `aria-live="polite"`, as `monthCaption` does (`:113`), so a change is announced.
- The page has no `back` parameter today. `latest` is new, so it doesn't collide with anything.
- One choice applies to every source card on the page.
- A missing or invalid value means "10 newest". It is parsed by a `parseLatestChoice` in `src/lib/time-windows.ts`, next to `parseBackDays`.

**The rows.**
- **Each row shows its year (CODEX1 round 33 F1).** `reportDate` formats only the weekday, month and day (`external-reports.ts:83–90`), and "10 newest" can now span a load's whole window, which is up to 120 months (`0092_external_sources.sql:88`).
  - Latest rows, restricted ones included, use a year-bearing UTC format, e.g. "Wed, Nov 25, 2026".
  - `reportDate` itself is changed (AGY4 F6). Its only callers are this card's Latest rows and the removed truncation notice (`ExternalSpeciesCard.svelte:153, 163`), so no second helper is left behind.
  - `external-reports.test.ts:69`, which expects "Tue, Oct 27", is updated to the year-bearing form.
  - Tested with a multi-year "newest" fixture asserting both years.
- Newest first, with the order `observed_on DESC, upstream_record_id DESC`.
- "10 newest": up to 10 rows.
- A day window: up to 50 rows (`LATEST_WINDOW_ROWS = 50`).

**The caption.**
- 10 newest (CODEX1 round 8 F4):
  - 10 returned: "The 10 newest of all reports stored when {region} was loaded."
  - 2–9: "All {n} reports stored when {region} was loaded, newest first."
  - 1: "The one report stored when {region} was loaded."
  - It says "newest", not "last two weeks", and it uses `latest.length`, with no count query.
  - Tested with 0, 1 and 10 rows.
- **Formatting the caption values (AGY4 F1, F2):**
  - `{through}` is `coverageEnd` and `{windowStart}` is the window's first day (see "One coverage end for every load"). Both are formatted with the year, in UTC, as `ExternalAttribution` already does (`:35–40`), e.g. "Nov 25, 2026".
  - `{reports}` below is `reportsText(n)` (`external-reports.ts:32–35`), which returns both the number and the noun, e.g. "1 report" or "1,204 reports". So no template writes the noun itself (CODEX1 round 36 F3).
  - ", newest first" is left out when there is one report.
- **For an omitted anchor** (CODEX1 rounds 26 F2, 27 F1, AGY4 F1; shortened per AGY4 re-review F4 for 320 px and to avoid awkward possessives), a basis clause in parentheses follows `{through}` directly. It modifies the date in every caption variant, e.g. "up to Nov 25, 2026 (UTC day retrieved)". It names what the cutoff actually came from:
    - when `ceiling` is the retrieval day, including when retrieval and finish fall on the same UTC day (the tie rule, CODEX1 round 29 F2): "(UTC day retrieved)"
    - when the finish day is strictly earlier: "(UTC day loaded)"
    - The server decides the clause: the coverage result carries `basis: 'retrieved' | 'loaded'`, and the card renders the clause from it.
  - Every date in these captions is formatted in UTC. The attribution's local-time "retrieved …" is left as it is, so the caption's "UTC" says why the two may differ by a day.
  - Tests assert the complete visible sentence for a full window and a partial one, each with an omitted anchor, e.g. "12 reports in the last 30 days up to Nov 25, 2026 (UTC day retrieved), newest first."
    - They are rendered together with the attribution, under a non-UTC viewer (`America/New_York`), with retrieval at 2026-11-25T00:30Z and finish on Nov 28.
- Window, at most 50 reports: "{reports} in the last {d} days up to {through}, newest first."
- Window, more than 50 reports: "Showing the newest 50 of {reports} in the last {d} days up to {through}."
- **Empty (AGY4 F2).** The exact sentences:
  - with a window: "No reports of it in the last {d} days up to {through}. That isn't proof it wasn't there."
  - newest, with nothing stored: "No reports of it stored when {region} was loaded. That isn't proof it wasn't there."
  - The caveat sits in the Latest caption itself. The card's existing caveat (`ExternalSpeciesCard.svelte:100`) shows only when the species' whole total is 0, so a species with reports outside a 14-day window would otherwise get none.
- **Partial coverage (CODEX1 round 2 F4).** A load whose window starts after the requested start, for example a 1-month load with "Last 90 days" chosen:
  - the query's lower bound becomes `max(coverageEnd − (d − 1), windowStart)`
  - the caption names the stored span, e.g. "{reports} from {windowStart} to {through}, the reports stored; the load doesn't reach back 90 days."
  - The empty form, in full: "No reports of it from {windowStart} to {through}, the reports stored; the load doesn't reach back {d} days. That isn't proof it wasn't there."
  - Tested with an omitted anchor too, where the basis clause follows `{through}` directly: "… to Nov 25, 2026 (UTC day retrieved), the reports stored; …".
  - Partial coverage plus truncation (CODEX1 round 3 F5) states all three facts, e.g. "Showing the newest 50 of {reports} from {windowStart} to {through}, the reports stored; the load doesn't reach back 90 days."
  - Tested with zero, with some, and with more than 50 reports in a partial window.
  - The old sentence "Protected or blurred reports are never listed, so this isn't proof there were none" goes away, because those reports are now listed.
  - What stays: no reports is never proof of absence. The wording follows the card's header rule.

**A row with a link** is unchanged: date, count, place line, observer when the source stores observers, "Sighting ↗", and a map or "Add to trip" when the point is precise.
- "Precise" stays as it is: lat/lon present and `uncertainty_m <= PIN_MAX_UNCERTAINTY_M`.
- **The `generalized` flag.** It goes with the recent table.
  - On prod, 0 of 12,217 recent rows have `generalized = true`, and both shipped producers emit `false`.
  - Release 1 accepts no `'recent'` rows at all (see contract.ts below), so a generalized legacy row can never reach a release-1 publish (CODEX1 rounds 10 F1, 11 F1).
  - The `reports-db.test.ts` r2 case (`:106–107, 269–277`) is retired with the recent fixtures.

**A row without a link (CODEX1 F3, F4).** It is cut down on the server, so nothing more reaches the browser.
- **Sent to the browser:** the date, the count and the place, which is the municipality or else the county.
  - No locality, point, observer or upstream id.
  - Its list key is a display key: `n{index}` within the card, never the sighting number. Artportalen uses the sighting number in its public link.
  - The upstream id is used only inside the SQL ORDER BY.
- **Why a link-less row gets this cut on every source:** a missing link only proves restriction for Sweden.
  - Norway can lack a link when neither the catalogue number nor ObsUrl is usable (`artsobs/config.ts:100`). There are 0 on prod today.
  - Applying the same cut to every source means a link-less row never shows a point or "Add to trip", whatever its source.
- **The label** depends on the source:
  - Artportalen: "Exact location and sighting link withheld by Artportalen" (CODEX1 round 2 F7). The public place is shown on its own line.
  - any other source: "No sighting link available"
  - The rule lives in a small per-source map in `reports.ts`, `NO_LINK_MEANS_RESTRICTED = new Set(['artportalen'])`, commented with [C1-5].
- **What it keeps:** the municipality map search link, since the municipality is public and already on the month card. It has no "Add to trip".
- **No doubled county in a map query (AGY4 F3).** `placeQuery(c, …parts)` always appends the region and country (`ExternalSpeciesCard.svelte:64–66`). So a coarse query passes the place only when it is a municipality (`p.level = 'subregion'`). A county-level row searches "Stockholms län, Sweden", not "Stockholms län, Stockholms län, Sweden". The same holds for unchecked-load rows, and both are tested.
- **Rendering:** it gets its own branch in the component, with no `whereText`, whose `locality.includes(place)` would fail on null. The render test asserts the coarse map destination.

**The place line** comes from the records fields, so it matches what the recent rows showed:
- `COALESCE(r.locality, p.name)`, where `p` is the report's own place, its municipality or else its county (CODEX1 F7).
- The records FK requires that place to exist, so the value is never null.
- On prod this matches every recent row's `locality` (table above).
- The extra "place" (municipality, shown beside a locality) keeps today's rule: `CASE WHEN p.level = 'subregion'`.

**The observer:**
- The recent rows stored `partyText(observers)`, which keeps names up to 200 characters and adds "+N".
- The app gets its own copy of `partyText` in `reports.ts`, applied to `external_records.observers`. A parity test checks it against the connector's on the same arrays.
  - The connectors don't import from `src/lib`, so this copies the existing `PIN_MAX_UNCERTAINTY_M` pattern.
- **The app's formatter** picks the most whole names for which `names + suffix ≤ 200` (CODEX1 round 7 F3).
  - The suffix is " +N", where N is the number of stored names omitted. That count is evidence.
  - When the stored array has exactly 50 names and some are omitted, the suffix is " +N or more". Records keep at most 50 names (`aggregate.ts:305`), so the party may have been larger.
  - N is recomputed whenever a name is dropped to make room.
  - When even the first name doesn't fit with its suffix, it is cut to `200 − suffix length`.
  - When every name fits, they're shown as they are, with no suffix and no claim of extra observers.
- **Parity with the connector's `partyText`** is asserted only where the two rules coincide: parties under 50 names whose first name fits with its suffix. There are exactly two documented exceptions, in this one place (CODEX1 rounds 6 F4, 25 F4):
  1. 50 stored names with some omitted: "+N or more", choosing names against that longer suffix. E.g. "Observer 01"…"Observer 50" gives 15 names + " +35" in the connector, and 14 names + " +36 or more" in the app.
  2. A first name that fills the budget: the connector returns it alone, with no "+N" (`aggregate.ts:512`), while the app cuts it and adds the suffix. E.g. a 200-character first name plus 49 more gives "+49 or more" within 200 characters.
- Tests:
  - the parity cases
  - each exception
  - 50 short names that all fit
  - a single 200-character name, shown as is
- This is a documented limit of the stored records. None exists on prod, where the largest party is 16, and adding a party total is out of scope.
- It is shown only when `source.storeObservers`, as today.

**Which reports.** A report counts when its taxon's `external_taxa.species_code` equals the page species. That is the same match `deriveSpecies` wrote into `external_recent_reports.species_code`:
- subspecies and nominate forms roll up the same way
- rank OTHER (genus, hybrid) never matches.

**The source-wide taxon row is the authority (CODEX1 round 11 F2).** `external_taxa` is shared by every county of a source, and each publish refreshes its rank (`lifecycle.ts:772–782`); `deriveTaxa` then clears OTHER codes source-wide (`taxa.ts:375–400`).
- So if county B's load reclassifies a pair as OTHER, county A's Latest list drops that pair's reports at once, before A is reloaded.
- That is the intended behavior: the source's current classification decides what a species report is.
- **What lags behind (CODEX1 round 12 F5):**
  - A's Unmatched list (`external_unmatched`) is materialized and rebuilt only in A's derive scope (`taxa.ts:299–301, 320–349`).
  - A's month cells can still match the pair by id and name even when re-derived (`taxa.ts:283–309`).
  - So A's month card and Unmatched list converge only when A's own aggregate inputs are replaced compatibly, by A's next load. A rematch alone may not do it.
  - This is documented, not fixed.
- Test: two counties share a pair, B republishes it as OTHER, and A's Latest drops it while A's months are unchanged.

## Server (release 1)

`src/lib/server/external-sources/reports.ts`:
- `externalSpeciesInRegion(regionCode, speciesCode, month, currentMonth, latest)`. `latest` is `'newest' | 14 | 30 | 60 | 90`.
- `ExternalSpeciesCard` gains these fields:
  - `latestChoice`
  - `latestTotal` (the window's count; null for "newest")
  - `latestFrom` and `latestTo` (the day window's bounds, or null)
- `ExternalLatestReport.url` becomes `string | null`.

The query, inside the existing `withReadSnapshot`:
```sql
SELECT to_char(r.observed_on,'YYYY-MM-DD') AS observed_on, r.count,
       COALESCE(r.locality, p.name) AS locality, p.name AS own_place,
       CASE WHEN p.level = 'subregion' THEN p.name END AS municipality,
       CASE WHEN p.level = 'subregion' THEN p.name END AS place,
       r.lat, r.lon, r.uncertainty_m, r.record_url, r.observers,
       (count(*) OVER ())::int AS total     -- day window only; cast, so not a bigint string
  FROM external_records r
  JOIN external_taxa t ON t.source_id = r.source_id AND t.upstream_taxon_id = r.upstream_taxon_id
                      AND t.canonical_name = r.canonical_name
  LEFT JOIN external_places p ON p.source_id = r.source_id AND p.place_key = r.place_key
 WHERE r.source_id = $1 AND r.region_code = $2 AND t.species_code = $3
   AND ($4::date IS NULL OR r.observed_on BETWEEN $4 AND $5)
 ORDER BY r.observed_on DESC, r.upstream_record_id DESC
 LIMIT $6
```
- `count(*) OVER ()` is computed before LIMIT, so `total` is the window's full count.
- With 0 rows there is no total, and that means 0. That covers a published card only; an unloaded card has no Latest block at all, as today.
- **Server-side projection:**
  - A row with `record_url` set is returned as today. `id` is the display key `n{index}`, because no client code needs the upstream id.
  - A row without a link returns only `observedOn`, `count`, `place: own_place`, `restricted: true`, `coarse: true` and `municipality`. `url`, `lat`, `lon`, `locality` and `observer` are all null.
  - **The coarse map search keeps its level (CODEX1 round 36 F2; contract as implemented, see Implementation notes).** The server sends `coarse: true` with the report's `municipality`, or null for county level, for restricted rows and for every row of an unchecked load. The card builds the query from those with its `placeQuery`: the municipality when there is one, else the region and country only. Locality never reaches it.
  - `place` stays the public label at either level.
  - Tests assert the actual href for a county-only restricted row and for an unchecked linked row.
- **The window** is `[coverageEnd − (d − 1), coverageEnd]`, with its lower bound raised to `windowStart` for partial coverage. `coverageEnd` is defined once, under "One coverage end for every load" below. The query, controls, captions and the card's attribution (`ExternalSpeciesCard.svelte:232`, `ExternalAttribution.svelte:46–47`) all use that one result.
  - **The two refresh fixtures (CODEX1 round 9 F4)** set `through = WINDOW_END` (`refresh-db.test.ts:197–207, 291–303`). They change to `WINDOW_END + 1 day`, with `retrieved_at` on or after it. So the normal refresh and the rollback test still reach `failAfterSwapForTest`.

**Index (decided by measurement during implementation, not assumed).** Without a new index the worst case measured on prod is 58 ms warm and 135 ms cold. I'll measure on birds_test, which is production-sized:
- the query above with and without `external_records_species_idx (source_id, region_code, upstream_taxon_id, canonical_name, observed_on DESC, upstream_record_id DESC)`, which should be about 30 MB
- a `LATERAL` per-taxon variant for "10 newest"

- The "newest" query and the windowed full-count query are timed separately (CODEX1 F9). Both cover:
  - Blackbird in SE-AB
  - a species matched through several taxa, species plus subspecies, for example a nominate.
- The index is kept only if the cold worst case clearly drops, and the numbers go into the td.
- If it's kept, it goes in release 1's migration as a no-transaction concurrent build, using 0064's retry pattern (`0064_species_month_freq_species_idx.sql:35–44`): drop an INVALID remnant, then build.
- Its extra cost on a load's records insert is measured the same way.

**`recentSpan` and `ExternalPublished.recent` are removed.** The truncation notice they fed ("had more reports in its last two weeks than are kept…") can't happen with records, because they aren't capped. Old snapshots keep their `recent_*` keys as unread data.

**`deriveSpecies` (`taxa.ts`):**
- The taxa UNION drops `external_recent_reports`. `external_taxa` with rank ≠ OTHER already covers every record's taxon.
- The `UPDATE external_recent_reports SET species_code` goes.
- The unmatched UNION drops the `'recent'` arm. Its COALESCE becomes taxon, else record. Records include every recent report, so no count changes.
- The header comment is updated.

**`taxonomy-sources.ts:91`:** the places-count UNION drops `external_recent_reports`. Records already include those place keys.

**`lifecycle.ts`:**
- `STAGE.recent`, the `'recent'` publish kind, the recent arms of the orphan-place check, the observer check and the taxon-name check all go.
- `PUBLISHED_DELETE_ORDER` drops `external_recent_reports`. That is safe only after the FK below is dropped.
- `clearStaging` stops touching `external_stage_recent`.

**`contract.ts` (release 1): `'recent'` is no longer a chunk kind (CODEX1 round 11 F1, replacing the round-1 accept-and-discard design).**
- `CHUNK_KINDS` drops `'recent'`, along with `RecentRow` and its parse case. A `'recent'` chunk now gets the existing unknown-kind 422, and a manifest listing one, or carrying a `counts.recent` key, gets `invalid_manifest`.
- `payload.ts` `PAYLOAD_KINDS` and `buildManifest` follow from `CHUNK_KINDS`, so release-1 connectors neither build nor count `'recent'`.
- **What this costs:** only an old connector's load in flight at the deploy, and only during the seconds between the app's reload and the connectors' reload, since both reload in the same `pm2 startOrReload`.
  - **What happens to that load (CODEX1 round 12 F2).** It gets a 422. That is non-retryable (`shared/ingest.ts:31–33`), so `failLoad` marks it `failed` (`lifecycle.ts:944–958`). A normal shutdown would have marked it retryable instead.
  - **Recovery depends on the load:**
    - An automatic refresh of a loaded county is retried by the refresh pass after the source's interval (`refresh.ts:317–331`), not on the next pass. Its "refresh failed" push goes to the owner.
    - A manual or first load is not retried by anything. The owner queues it again with Load in Admin → Sources, or I re-queue it with his go.
  - The no-load-at-deploy check (cutover gate step 5) makes this unlikely, and any such load is reported after the deploy.
- **An attempt the old app had already given `'recent'` receipts** can't finish under release 1. Its manifest lists a kind release 1 rejects, so finish returns 422 and the earlier county stays intact.
  - No staged recent row is ever read, which closes the generalized-row and membership edges (CODEX1 rounds 10 F1–F2, 11 F1).
  - Tests (CODEX1 round 12 F3), each with an already-written `'recent'` receipt, finishing with no chunk retry, and each leaving the published county unchanged:
    - a legacy manifest listing the chunk is refused with `invalid_manifest`
    - an otherwise valid release-1 manifest that omits it is refused with `manifest_mismatch` (`lifecycle.ts:647–650`), which proves the stored receipt is what's checked.
  - **A finish the old app already committed is replayed, not refused (CODEX1 round 30 F1).** Suppose the connector lost the response and retries on release 1 with the same fence. `lifecycle.ts:818–824` returns the stored result before the manifest is parsed (`:832–841`), so the 422 applies only to an attempt still awaiting publication. That order is kept.
    - Test, across versions: an attempt finished with a legacy manifest carrying `recent`, replayed under release 1, gets HTTP 200 and the original result, with no second publication. Also when the load is already `superseded`.
- **`external_load_chunks`:** its CHECK keeps `'recent'` as an allowed stored value, for old receipts. Release 1 never writes it, and `verifyManifest` reads only the attempt in hand.
- **Every load must state its records (CODEX1 rounds 2 F1, 3 F1).** `verifyManifest` refuses with a 422 `records_required`:
  - a manifest with no `counts.records` key. An explicit 0 is accepted. Both deployed connector builds emit every known count (`shared/payload.ts:72–74`); only a pre-td-769300 build omits it.
  - The refusal happens before `publish`, so the previous county stays intact.
  - Tests:
    - a manifest with totals and no `counts.records`, sent against a previously populated county: refused, existing load and records survive
    - a manifest with records: publishes
    - explicit `records: 0` on a county that has no published records: accepted
- **Records must cover the month counts in every species and month cell, on every load (CODEX1 rounds 7 F1, 8 F1, 9 F1).** `finishLoad` refuses, with `records_required`, when any staged region-level `taxon_month` cell `(upstream_taxon_id, canonical_name, month)` has more `reports` than the staged records of that taxon pair dated within `[window_start, window_end]` in that calendar month.
  - Region-level means `place_key = region_code`, so municipal rows aren't counted twice.
  - The connector sends each keyed record and increments the same taxon and month cell (`aggregate.ts:221–240, 401–413`), so a complete load always passes. On prod every cell passes today (table above).
  - A county-wide total could hide a species that lost its records behind other taxa. Per cell it can't.
  - A load with no counted reports needs no records.
- **Membership of recent rows** no longer needs proving (CODEX1 round 10 F2): release 1 publishes no recent row from any producer. The connectors' own tests keep checking that every accepted record reaches the record spool.
- **County month totals are backed by records too (CODEX1 round 34, second reply, and round 35).** For each calendar month, the in-window records whose taxon has rank SPECIES or SUBSPECIES must be at least the county's `totals.reports − totals.unkeyed`.
  - At finish the rank comes from this load's staged taxa. At cutover it comes from the current published ranks, which are shared across counties; that is accepted, see "The source-wide taxon row is the authority".
  - `unkeyed` counts reports with no species-level taxon, rank OTHER included (`aggregate.ts:235–241`), even though `sendRecord` still emits an OTHER record (`:268–294`). So an OTHER record, such as Laridae, can't stand in for a missing species report.
  - `reports − unkeyed` is therefore a lower bound on species-keyed reports, not their exact count (CODEX1 round 36 F1). A month whose only report is the Laridae one needs 0 species records. Its stored OTHER record is asserted on its own.
  - The producer sends every taxon-bearing record before incrementing those totals (`aggregate.ts:221–241, 267–275`).
  - This catches a replacement that sends all 12 county totals but loses both its `taxon_month` and its records. Both cell checks would have nothing to compare, and `checkTotals` allows a positive gap (`lifecycle.ts:705–724`).
  - Taxon-month gaps backed by records stay allowed, and a report with no usable taxon id needs no record.
  - **Municipal sums never exceed the county (CODEX1 round 35 F2).** For each month, the summed municipal `reports − unkeyed` must be at most the county's. The producer counts every municipal report at county level too (`aggregate.ts:225–241`), so county totals of zero can't hide a municipality's report with no records.
  - Checked read-only on prod, with the species-rank count and the municipal sums: all 48 county-months across the 4 counties pass both.
  - The same bound runs at cutover.
  - Tests:
    - that empty replacement is refused, and the prior publication survives
    - **The existing gap fixture (`ingest-db.test.ts:219–233, 409`).** It has 18 county taxon reports, a county total of 25 and 2 unkeyed, so it needs 25 − 2 = 23 species-rank records.
      - `recordsFor(taxonMonthRows)` supplies 18.
      - Five more species-rank records are added explicitly for the gap, of a taxon outside `taxon_month`, so the gap stays 5.
      - The five-report gap assertion is unchanged.
    - a mixed month: 2 reports, 1 unkeyed, no `taxon_month` rows and only a Laridae record. It is refused, and the prior publication survives.
    - county totals of 0 with one keyed municipal report and no records: refused, prior publication intact
- **What these finish checks are for.** They refuse a load whose own aggregates and records contradict each other, which is the shape a lost or partial record spool produces. They are not a proof against every possible malformed manifest. The producers are the two connectors in this repo, and their own tests pin what they emit. A further invariant is added only when a reviewer shows an input that one of those connectors can actually produce.
- **Municipal cells never exceed the county cell (CODEX1 round 23 F1).** `finishLoad` also refuses, with `records_required`, when, for any taxon pair and month, the summed municipal `taxon_month` reports exceed the county cell, with a missing county cell counting as 0.
  - The shipped producer increments both levels for a municipal report (`aggregate.ts:225–241`), so a real load passes.
  - Without this, a municipal-only cell has no county cell for the records check to compare against.
  - The county-to-records check stays as it is, so municipal rows are never counted twice.
  - The same check runs read-only at cutover.
  - Tests:
    - a replacement whose robin is counted only at municipal level, with 0 records: refused, the prior publication survives
    - one report counted at both levels needs exactly one record
- **One coverage end for every load (CODEX1 rounds 8 F3, 23 F2, 24 F1–F2, 25 F1–F2). This block governs; nothing else in the plan restates it.**
  - **A stored load with no `retrieved_at`** (`0092_external_sources.sql:89–105` allows NULL; new manifests require it) is `invalid` before any day is computed (CODEX1 round 30 F2).
    - Covered with an owned legacy fixture: the card shows newest only, and the cutover reports the load as unverifiable.
  - **Days used:**
    - `retrievalDay` is the UTC day of `retrieved_at`.
    - `finishDay` is the UTC day of the database transaction timestamp that finish persists as `finished_at` (`lifecycle.ts:902`). At finish, the same `now()` is read inside that transaction.
    - `ceiling = min(retrievalDay, finishDay)`.
  - **Explicit `through` (a calendar day):**
    - valid only if `window_end < through ≤ ceiling`
    - then `coverageEnd = through`. The attribution reads "reports through {date}", and the captions use the date alone.
  - **Omitted `through`:**
    - valid only if `window_end < ceiling`
    - then `coverageEnd = ceiling`. The captions append the basis clause once (see the caption rules), and never claim the source was read through that day.
  - **The checks at finish:**
    - The manifest parser (`contract.ts:793`) checks `window_end < through ≤ retrievalDay`.
    - Finish checks the finish-day bound and the omitted branch inside its transaction, before the swap, even with 0 records.
    - Both refuse with 422 `invalid_manifest`, the code `lifecycle.ts:840–841` already maps parser errors to. The message names the anchor.
  - **The reader:**
    - `toState` (`reports.ts:125–148`) keeps a three-way `coverage` result, `{ kind: 'through' | 'omitted' | 'invalid', end, basis? }`, where `basis` (`'retrieved' | 'loaded'`) is set only for `omitted`. It is computed from the raw stored snapshot before any normalization. A present but unparseable `through` is `invalid`, not omitted.
    - For `invalid`, the card shows no Window control (a `?latest=` is ignored), only the 10 newest, with "… stored when {region} was loaded". The attribution then shows no "reports through" date, and no interval is ever displayed.
  - **Help** says it in plain language (AGY4 F5): the window is "counted back from the load's 'reports through' day, or, for an older load without one, from the UTC day it was retrieved or loaded".
  - **Tests:**
    - explicit `through` above `retrievalDay`, refused by the parser
    - explicit `through` equal to `retrievalDay` but above `finishDay`: a 23:59 UTC finish with `retrieved_at` 00:01 the next day and `through` that next day, refused at finish
    - omitted `through` with `ceiling ≤ window_end` on an empty replacement: refused
    - each refusal asserts `invalid_manifest` and that the prior load survives
    - `through = window_end`: refused, as a contract-boundary test
    - reader with `?latest=60`:
      - a stored unparseable `through`: newest only, no control, no interval
      - a genuinely omitted `through` whose retrieval day (Nov 25) and finish day (Nov 28) differ: anchors on Nov 25, with the clause "(UTC day retrieved)" (CODEX1 round 28 F1)
      - the reciprocal case: finish at Nov 25 23:59Z, retrieval at Nov 26 00:01Z (within the 5-minute skew of `contract.ts:779`). It anchors on Nov 25 with "(UTC day loaded)".
      - the same-day case: retrieval and finish both on Nov 25. It anchors on Nov 25 with the retrieval clause, and the full caption is asserted.
- **Record dates stay within `[window_start, coverageEnd]` (CODEX1 round 22 F1).** `finishLoad` refuses, with `records_required`, any staged record dated outside it.
  - The connectors already drop records outside `[window.start, window.through]` (`aggregate.ts:198–201`), so a real load passes.
  - Without this, an out-of-range record could lead the "10 newest" list.
  - **Cutover (CODEX1 round 26 F1)** first classifies each published load's coverage as `through`, `omitted` or `invalid`, using the same function as the reader. The parser accepts a present JSON `null` (`contract.ts:785–794`), which counts as omitted.
    - Only for a valid kind does it count records outside `[window_start, coverageEnd]`. An empty load reports "0 records, coverage {kind}", not a bare zero.
    - An `invalid` load is reported separately as unverifiable. The cutover proceeds anyway, because the card's newest-only behavior for it is safe, and the load is listed for the owner. Its county is fixed by its next release-1 load.
    - Covered: a legacy `through: null`, classified as omitted, and an unparseable stored `through`, classified as invalid. The gate's result is asserted separately from the card's.
  - Tests:
    - one record a day past `coverageEnd` in an otherwise valid replacement: refused, the prior county survives
    - a record dated exactly on `coverageEnd`: accepted
- **Where it runs.** After `verifyManifest` and `checkTotals` (`lifecycle.ts:705–724`), before `publish`. It is one grouped query on the staging tables.
- **The int4 overflow test (CODEX1 round 9 F2).** `ingest-db.test.ts:1302–1316` publishes 2,147,483,648 reports with no records, and no conforming load can reach that, because `MAX_LOAD_ROWS` is 1,000,000.
  - It becomes a bounded regression of the bigint derivation, run at the derivation layer (`deriveSpecies` / the unmatched sum) on owned rows written straight into the published tables. It no longer goes through finish.
  - The finish refusal is tested separately. No fixture generates billions of records.
- **Tests:**
  - replacement where one species' cell is short while county totals stay equal (other taxa make up the difference): refused, earlier load and records survive
  - replacement with 1 record against 100 reports: refused
  - first load with 0 records against 100: refused
  - 0 against 0: accepted
  - municipal rows don't count
- **Fixtures (CODEX1 round 9 F3).**
  - **Fixtures with explicit records** (`publishRecords`, `ingest-db.test.ts:930–950`, and the 1-record-per-county replacements at `:1004–1015`) derive their `taxon_month` and totals rows from their own record sets, using a test helper `aggregatesFor(records, taxa, window)` (CODEX1 round 11 F3).
    - It takes each record's taxon metadata (rank, raw name) and the window.
    - An OTHER record, such as the Laridae one (`:902–905, 930–934`), counts in both `reports` and `unkeyed` of its month's totals, and in no taxon cell (CODEX1 round 36 F1).
    - A SUBSPECIES record, such as the crow (`:1130–1141`), keeps its own taxon cell.
    - Only in-window records are aggregated.
    - Both cases are asserted. Their exact record counts stay as they are.
    - **Fixture dates follow the window (CODEX1 round 18 F2).** `record()` fixes its date at 2026-06-03 (`ingest-db.test.ts:912`), while the window rolls with the database clock (`:98–99`). Once June 2026 falls outside the window, `aggregatesFor` would emit no month row for that robin, and the override test at `:1158–1161` would fail its precondition.
      - The in-window fixture date is derived from the window that finish uses.
      - The round-trip expectation at `:968` follows it.
      - The deliberately post-window records keep their own dates.
    - **The frozen queue-window test (CODEX1 round 27 F3).** `ingest-db.test.ts:1388–1398` freezes the queue in October 2026 and expects the September 2026 window to publish.
      - Its records are generated from that fixed accepted window, passed to the generator, not from the shared rolling one.
      - Both assertions stay: the wrong end gets 422, and the accepted end publishes.
    - The unknown-taxon refusal case (`:1022–1029`) builds valid aggregates first and then removes the taxon from the metadata sent, so it still exercises the server refusal.
  - **Aggregate-only fixtures that count reports** (the shared dataset's 18 region reports at `:219–225`) get matching records from `recordsFor(taxonMonthRows)`. Only small counts are used.
  - **Aggregate-only fixtures with no counted reports** send `records: 0`.

**Admin → Sources load summary (CODEX1 round 3 F3).** `SourcesPanel.svelte:508–514` prints `counts.recent` unconditionally, and `finishLoad` fills missing kinds with 0 (`lifecycle.ts:883–885`), so every new load would read "0 recent reports".
- The summary goes by which keys the stored result has, and their values (CODEX1 rounds 13 F3, 16 F2). Older finishes stored every kind known at the time, with 0 as the default (`lifecycle.ts:883–885`). So an older publication can hold both `records: 0` and `recent: 2` (`ingest-db.test.ts:403–418`).
  - `counts.recent` > 0 and `counts.records` absent or 0: an older publication, shown as "{n} recent reports".
  - Otherwise, with `counts.records` present: "{n} reports", "0 reports" included. A release-1 result has `records` and no `recent` key.
  - Only `counts.recent` present and 0: "0 recent reports", as today.
- Render cases:
  - a positive records count
  - release 1's `records: 0` with no `recent` key, shown as "0 reports"
  - the older `records: 0, recent: 2` shape, shown as "2 recent reports"
  - an older shape with no records key

**Migration `0106_latest_from_records.sql` (release 1):**
- **FK drops: no deadlock with an old-app publish (CODEX1 round 6 F1).** `finishLoad` locks `external_loads` and later deletes from `external_recent_reports` (`lifecycle.ts:493, 788–790`). A plain `DROP CONSTRAINT` locks in the opposite order.
  - So the two drops run in one `DO` block that retries up to 60 times, one second apart.
  - Each try is a subtransaction. It takes `LOCK TABLE external_loads, external_places, external_recent_reports IN ACCESS EXCLUSIVE MODE NOWAIT`, all at once, then drops both FKs.
  - `lock_not_available` rolls the subtransaction back, which releases anything it took, then sleeps and retries. The migration never waits while holding a lock, so it can't take part in a deadlock.
  - After 60 failed tries it raises, and the deploy stops before PM2 reloads.
  - Idempotent: it looks the FKs up by referenced relation in `pg_constraint`, not by name, and drops only those that exist.
  - Release 1's publish no longer deletes from that table, so its rows must not block a place or load delete.
  - After migrating birds_test, a check confirms that no FK from `external_recent_reports` remains.
- **`external_loads.pins_checked`** is added inside the same NOWAIT-retry block, together with its backfill (see the cutover gate, step 3). Adding a column with a constant default is a catalog-only change. The old app's inserts and updates don't name the column, so the default applies.
- **The DO block commits on its own** before the optional concurrent index, which is a separate no-transaction step in 0064's style. If the index is kept, it goes in its own file, `0106b`/`0107`, renumbered so release 2 is `0108`, because a concurrent build can't share a file with a transaction.
- The index, if the measurement keeps it.
- Nothing is dropped.

**Release 1 under the old app** (migration done, PM2 not yet reloaded):
- The old app still reads, writes and deletes `external_recent_reports`. The table and its columns are unchanged, so it works.
- Its publish still deletes recent rows before places, so dropping the FK changes nothing for it.

## Connectors (release 1)

`src/connectors/shared/aggregate.ts`:
- These go: `keepRecent`, `recent`, `newest`, `pruneAt` / `pruneFloor`, `recentFields`, the recent part of `payload()` and the `recent_truncated` / `recent_without_link` notes, the `recentKeepDays` / `strictRecent` options and `RegionPayload.recent`.
- The "a place that only has recent rows" loop goes. Every record already creates its municipality's place in `add()`.

Other connector files:
- `limits.ts`: `RECENT_DAYS`, `RECENT_KEEP_DAYS` and `MAX_RECENT_ROWS` go, unless still used elsewhere.
- `artportalen/config.ts`: `RECENT_KEEP_DAYS_SE` goes.
- `artportalen/fetch.ts`: its options go.
- `artportalen/run.ts`: the snapshot drops `recent_from`, `recent_to` and `recent_truncated`. `through` stays.
- Ingest: the connectors stop sending `'recent'` chunks. With `'recent'` gone from `CHUNK_KINDS`, the manifest has no `recent` key in `counts`.

**Two producer fixes (CODEX1 round 37 F1–F2).** Both are inputs the connectors can actually produce.
- **Mixed rank evidence for one taxon pair (`aggregate.ts:275–292`).** Each Artportalen sighting is classified on its own (`artportalen/records.ts:104–110, 155–157`). Two sightings with the same taxon id and name can therefore arrive once with no `taxonRank` (OTHER) and once as SPECIES.
  - Today the first one decides the staged rank, so the county-month check would refuse a complete load in one order and pass it in the other.
  - **Rule:** explicit species-level evidence upgrades the pair's staged taxa row. If the row is OTHER and a later sighting of the same pair carries a SPECIES or SUBSPECIES taxon, the row takes that rank and `raw_name`. A species-level row is never downgraded.
  - Per-sighting `unkeyed` counts stay as they are.
  - The upgraded pair matches its species. So that rank-less sighting's record also appears in Latest for the species, while it still counts as unkeyed in the month cards. This is documented.
  - Tests: both orders give the same staged rank and both pass finish. The mixed-Laridae refusal, for distinct pairs, stays.
  - **The card's zero-total header no longer contradicts Latest (CODEX1 round 45 F1).** A rank-less October sighting counts as unkeyed, and a November one falls after the window's complete months. So the month totals can be 0 while Latest lists both.
    - **Every zero total** uses the monthly-count sentence at `ExternalSpeciesCard.svelte:96–99`, whatever the Latest choice (CODEX1 round 46 F1): "The monthly counts for {region} in {window} include no reports identified as {species}." It is followed by today's caution, "Some sensitive species are hidden by the source, so this doesn't mean it isn't there."
    - Only the pointer depends on what is visible. When the Latest list shows rows, it adds: "Reports of it still appear under Latest reports below." (AGY4 re-review F1)
    - Test: the mixed-rank fixture, rendered under "10 newest" (both rows, with the pointer) and under "Last 14 days" (no rows, no pointer). The monthly sentence is identical in both.
  - **Every statement the card derives from the monthly counts is scoped to them (CODEX1 rounds 45–48).** That way it can never contradict a Latest row. This is the complete list, covering every count-derived sentence in `ExternalSpeciesCard.svelte`:
    1. Zero whole-window total (`:96–100`): as above.
    2. The lead, with a positive total (`:103–106`): "{reports} of {species} in the monthly counts for {region}, {window}. Each cell adds up that month across the whole window."
    3. `monthCaption` (`external-reports.ts:49–55`, announced through `aria-live` at `:113–115`) gets a `speciesName` parameter, and both branches are scoped (CODEX1 round 49 F1). With `{reports}` = `reportsText(n)` and `{share}` formatted as today:
       - positive, with the wording from the AGY4 re-review (F2):
         - total > 1: "The monthly counts identify {n} of the {total} bird reports in {region} in {month} as {species} ({share})."
         - total = 1: "The monthly counts identify the 1 bird report in {region} in {month} as {species} (100.0%)." Covered (CODEX1 round 51 F2).
       - zero, with bird reports counted that month (CODEX1 round 50 F1, AGY4 re-review F3). It keeps the month's denominator and share, as the original card spec requires (`docs/2026-10-21-external-sources-plan-CC.md:664–665`):
         - total > 1: "Of the {total} bird reports counted in {region} in {month}, none were identified as {species} (0.0%)."
         - total = 1: "The 1 bird report counted in {region} in {month} was not identified as {species} (0.0%)."
       - no bird reports counted that month: "No bird reports were counted in {region} in {month}, so no share is available."
    4. The "Where in {month}" fallback (`:118–122`): "The monthly counts have no reports of it in {month}." The next sentence, "These are the municipalities with the most counted reports across the whole window.", appears only when the list has entries.
    5. An empty list with `placesScope = 'month'` (`:136–139`): "The monthly counts place its {month} reports only at county level, with no municipality given."
    6. An empty list with `placesScope = 'window'` (`:140–141`): "The monthly counts place every report of it only at county level."
  - Statements that are not count-derived keep their wording: "No {source} reports are loaded for {region} yet." and the Latest captions, which describe the listed rows themselves.
  - Tests use the mixed-rank pair:
    - **Zero month with a denominator:** the ranked September and rank-less October sightings. October reads "The 1 bird report counted in Stockholm in October was not identified as Blackbird (0.0%).", beside the October Latest row. The unavailable-share case, a zero denominator, is tested on its own.
    - **Existing expectations updated for the new argument and wording:** the four `monthCaption` calls in `external-reports.test.ts:37–46`, and the SSR expectations in `external-render.test.ts:102, 136, 143, 152–153`. The strip, share and absence-wording checks next to them are kept.
    - **Same month:** a ranked and a rank-less October sighting of one pair. The positive caption reads "The monthly counts identify 1 of the 2 bird reports in Stockholm in October as Blackbird (50.0%).", and both October Latest rows are listed below it.
    - a ranked September sighting and a rank-less October sighting, both in complete months. With October and "10 newest" chosen, the October wording (3, 4) and the October Latest row are asserted together.
    - the ranked September sighting at county level, and the rank-less October one in a named municipality. Messages 5 and 6 are each rendered with the Latest row's municipality visible, and the "These are the municipalities…" sentence is absent when the list is empty.
    - Both counting rules stay as they are.
- **Short writes in the record spool (`shared/spool.ts:54–59`).** `flush` ignores the byte count that `writeSync` returns and clears the whole buffer. So a short write could drop a tail of records while the file still parses, and `buildManifest` counts what is read back (`shared/payload.ts:68–75`).
  - One shared `writeAll(fd, text)` helper loops `writeSync` until every byte is written, or throws. Both buffers use it: `RecordSpool.flush` and Sweden's `MonthBuffer.flush` (`artportalen/fetch.ts:96–100`), which has the same unchecked single write (CODEX1 round 38 F1).
  - **Sweden also checks each slice after reading it back.** `readCounty` feeds only the rows read from disk to `agg.add` (`fetch.ts:306–328`). So each accepted slice must yield exactly `buffer.ids.size − buffer.absent` records from disk, or the county read fails as retryable. Otherwise a lost tail would make `recordRows` and the manifest agree on the smaller count.
    - Test: an offline fixture loses a whole-line tail before aggregation and is refused.
  - The shared manifest builder also compares `payload.stats.recordRows` (`aggregate.ts:449–459`) with the records counted from the spool. On a mismatch it throws a recognized `SpoolIntegrityError`.
  - **Every spool failure raises that same error, at the point where it happens (CODEX1 round 39 F1).** That covers a write that can't complete in `writeAll`, an I/O error, and a read-back or JSON decode error such as a partial last line (`spool.ts:86`). The same holds for Sweden's `MonthBuffer`. The reason given never includes record contents.
    - Tests: a partial final JSON line, and a write that can't complete. Each asserts that Norway's `/fail` body has `retryable: true` and that `/finish` is never called. The whole-line-tail case stays for the count guard.
  - **Cleanup after a successful finish is not a load failure (CODEX1 round 40 F1).** `spool.close()` can throw on `closeSync` / `rmSync` in the runners' outer `finally`, after `/finish` has already published (`shared/spool.ts:100–105`, `artsobs/run.ts:165–179, 202–206`, `artportalen/run.ts:222–238, 260–264`).
    - So a close error is caught there. It is logged as a sanitized `spool_cleanup_failed` diagnostic, and the settled outcome is kept.
    - The timers and the stop listener are always disarmed, in their own `finally` that runs first.
    - **Both close methods always attempt removal (CODEX1 round 41 F1).** `RecordSpool.close()` (`spool.ts:101–104`) and `MonthBuffer.close()` (`fetch.ts:117–120`) detach the fd first (set it to null), then close it, then call `rmSync` in a `finally`. A close error then can't leave the whole `records.jsonl` on disk.
      - Covered: a close error on an open fd with removal succeeding. The directory is gone, and the runner keeps its original outcome.
    - **One `detachAndClose()` at every close site (CODEX1 round 42 F1).** It copies the fd, sets the field to null and then closes the copy. It is used:
      - in `reset()` (`spool.ts:36–39`), before the reopen, so a failed `openSync` leaves no stale number that a later close could use on an unrelated file
      - in the read-back paths, `RecordSpool.chunks()` (`:66–70`) and `MonthBuffer.records()` (`fetch.ts:103–107`)
      - in the final `close()`
      - Test: a successful close, then a failed reopen. Final cleanup removes the directory without closing the old fd again.
    - **Partly constructed spools clean up after themselves (CODEX1 round 42 F2).** Both constructors create a temporary directory before opening the file (`spool.ts:29–33`, `fetch.ts:83–87`). So once `mkdtempSync` has run, construction is guarded: if the open fails, the constructor removes the directory and throws the sanitized retryable `SpoolIntegrityError`.
      - Test, for each class: file open forced to fail after the directory was created. The parent directory has no new entry.
    - Only failures before `/finish` become `SpoolIntegrityError`.
    - Runner test: removal is forced to fail after a successful `/finish`. It asserts `done`, exactly one finish, no `/fail`, and released timers. The pre-finish retryable tests stay.
  - Both runners map that error to a retryable failure (CODEX1 round 38 F2). Norway's runner passes `retryable: false` for unrecognized errors (`artsobs/run.ts:188–197`), so it gets an explicit case.
  - The load fails as retryable, and the previous county stays.
  - Both runner tests assert that the actual `/fail` body has `retryable: true` and that `/finish` was never called.
  - Tests:
    - a short write that is retried to completion
    - a spool missing a current-month tail row after a complete-month row: refused before finish
  - No new server invariant is needed for this.

**Effect:** Sweden no longer keeps the recent-candidate buffer during a read. That buffer is pruned only once it passes a threshold that starts at 2 × 20,000 and grows to twice the surviving candidates (`aggregate.ts:182–183, 325–327`), so it has no fixed upper bound.

**Measuring it (CODEX1 F11):** like for like, with no provider call.
- A test-only script feeds the same synthetic input through `CountyAggregate`, before and after: 600k records over 12 months, with SE-AB's spring density.
- It samples peak `heapUsed` every 50k records.
- The numbers go in the td. They are informational and not a CI gate.
- No real `--once` run against Artportalen is made without the owner's go.

## Release 2 (a later, separate deploy)

**Release 2 drops the two tables, and nothing else (CODEX1 round 2 F2).**
- **Migration `0107_drop_recent_reports.sql`:** only `DROP TABLE IF EXISTS external_recent_reports, external_stage_recent`.
- **The contract is unchanged.** Release 1 already removed `'recent'`.
- **Release 1 during release 2's migration window:** release 1 never reads or writes either table. So nothing breaks.
- **Precondition (CODEX1 round 18 F1),** checked read-only on prod. It says nothing about any local database.
  - **The county set is frozen at cutover:** every (source, region) pair with a published county then, including an old-app first publication caught in reconciliation. It is recorded in the td.
    - Mapped counties that have never been loaded are not in it. Migration 0103 registers all 21 Swedish counties, and a closed county can't load (`lifecycle.ts:275–276`).
  - **For each pair,** the published load must be a release-1 publication: a `done` result with a `counts.records` key and no `counts.recent` key. So an old finish during the handoff can't satisfy the gate.
  - **A required county that closes before it qualifies** is reported to the owner as a blocker, for his decision.

**Boundary safety, by construction rather than by a scratch-database harness (CODEX1 round 5 F1–F4).** A harness that runs pinned old code against migrated scratch databases would itself need guarded env, the repo's runner, seeded taxonomy and phase-aware checks. The two boundaries are instead made safe in ways that can be checked directly.

**Old app under 0106** (the deploy window before PM2 reloads):
- 0106 contains only:
  - the NOWAIT-retry DO block dropping `external_recent_reports`' two FKs (`0092_external_sources.sql:334–337`), which never waits while holding a lock
  - `external_loads.pins_checked` (`NOT NULL DEFAULT false`) and its backfill, in the same block
  - optionally the concurrent index, in its own file
- None of these can make a statement fail that succeeded before.
  - Dropping a constraint only removes failure modes.
  - A defaulted column that the old app never names is filled by its default.
  - A concurrent build takes no lock that blocks writes.
- The old app's reads, inserts and deletes on the table are unchanged.
- CODEX1 round 1 already judged the FK change sufficient for the old app. A reviewer checks that 0106 holds nothing else.
- It runs through the normal runner (`migrate_pg.sh`), as every migration does.

**Staging rows left by a load that crosses the cutover (CODEX1 round 6 F2).**
- A load the old app had already staged recent rows for keeps those `external_stage_recent` rows after release 1. Release 1 never reads, publishes or deletes them. The old attempt can't finish (contract.ts above), but a later attempt under the same load id can, once `clearStaging` has removed its receipts. So the captured ids from cutover step 6 are what release 2's residue check uses.
- This is accepted as bounded retention: they are never read or published, and only a load in flight at that one deploy can leave them.
- Release 2's `DROP TABLE` removes them, so they last at most until release 2.
- Release 2's precondition also checks read-only on prod that the count of such rows is all that is left. A test confirms the drop removes them.

**Release 1 under 0107** (the window before release 2's reload):
- Release 1 never names either table.
- A static test in release 1 enforces this. It scans `src/` and `backend/` outside migrations and test files, and fails on `external_recent_reports` or `external_stage_recent`.
- It accepts no `'recent'` chunk, so it writes no receipt of that kind.
- So dropping the tables cannot break a running release 1.
- Release 1's tests run in the normal suite against birds_test, where the tables still exist until release 2.

**Release 1's other cross-version cases** are ordinary suite tests, using the same parser in both releases:
- release 1's connector manifest has no `recent` key and does have a `records` key
- an old `'recent'` chunk gets 422, and a manifest listing one or carrying `counts.recent` gets `invalid_manifest`. The county stays intact.
- the `records_required` refusals.

**No rollback past release 1 (CODEX1 rounds 2 F3, 3 F2, 4 F1).** Once release 1 is deployed, problems are fixed forward. The old app is never restored.
- The procedure needed to restore it safely is large. It would quiesce producers and connectors, capture affected counties, re-queue fresh loads under old builds and hide Latest lists until rebuilt. That covers a feature whose worst failure is a wrong Latest list.
- The deploy-time window, where the old app runs under 0106 until PM2 reloads, is covered by 0106's contents: the NOWAIT-retry block with the two FK drops, plus `pins_checked` and its backfill, and the optional index in its own file (see Boundary safety).
- This is stated in the td and the devlog.

## Help, About

- Help's species-card paragraph (`help/+page.svelte:530–535`) still says "a Norwegian county" / "Reported on Artsobservasjoner" and "a link to each sighting" (AGY4 F5). It is updated to cover Norway and Sweden, saying that blurred or protected Swedish reports show date, count and the municipality when available, otherwise the county (CODEX1 round 37 F3), as `:509–511` already says for Sweden.
- Help → Norway/Sweden sections, the paragraph about Latest reports: the choice, the 50-row cap, blurred or protected Swedish reports listed with their municipality when available, otherwise the county, but without the exact location or sighting link, and the window counting back from the load's "reports through" day.
- About → Version History: one entry. Also fix "plus the latest two weeks" (about:140, help:501). A load reads the complete months plus the current month through the load day, and that stays true.

## Tests

- **`reports-db.test.ts`:**
  - Fixtures move from `external_recent_reports` to `external_records` + `external_taxa`.
  - newest-10 order, with ties broken by record id
  - the day window bounds, counting from `coverageEnd`, in each of its three kinds (see its block)
  - 50 rows with the right `latestTotal`
  - a no-link row is listed with no url, no point and its municipality
  - a rank-OTHER record is never listed
  - a subspecies record rolls up
  - observers go through `partyText` and are hidden when `storeObservers` is off
  - a report older than 14 days is now listed, the regression the owner asked for.
- **`external-render.test.ts` has three separate cases (CODEX1 rounds 50 F2, 51 F1):**
  - `:164–167` (`published: null`, `queueable: false`) keeps its no-form assertion unchanged. It also protects the loading-closed notice.
  - The second card at `:168` inherits `published` and only sets `queueable: false`. It now asserts the Window select is present, with no queue POST and no Reload button.
  - The unloaded viewer at `:157–160` stays its own case.
- **`external-render.test.ts`:** each caption variant, the no-link row and the control's options and selected state. The removed truncation notice and footnote are gone.
- **`time-windows.test.ts`** (or the existing time-windows tests): `parseLatestChoice`.
- **`taxa.test.ts` / `ingest-db.test.ts`:**
  - `deriveSpecies` without recent
  - unmatched counts unchanged
  - a `'recent'` chunk gets the unknown-kind 422, and the county stays intact (cross-version cases)
  - **The year-zero regression (CODEX1 round 12 F4).** `ingest-db.test.ts:1319–1324` sends a recent chunk, and under release 1 the unknown kind alone would satisfy its 422. It moves to a valid `records` envelope with `observed_on: '0000-01-01'` and asserts the date-specific error.
  - **The chunk-level observer toggle** (`:764–771`) moves to a `records` row with a non-empty `observers` array.
  - the publish table lists updated.
- **`taxonomy-sources-db.test.ts` (CODEX1 round 4 F4):**
  - The recent row seeded at `:217–223` becomes a record at the already-counted place.
  - The `:297–298` assertion becomes "its joined `external_taxa.species_code` becomes C".
  - The distinct-place and cross-county assertions stay, and the places count is checked without recent.
- **The frozen Norway payload regression (CODEX1 round 17 F2).** `artsobs/parity.test.ts:24–51` hashes the whole chunk list and manifest, as well as the records and the filter fingerprint.
  - **Inputs on the runner's basis (CODEX1 round 38 F3).** The test collects records separately and gives `buildManifest` only the `buildChunks` output, which excludes records (`artsobs/parity.test.ts:18–30`, `shared/payload.ts:47–56`). The new count guard would throw on that.
    - So the test now includes the collected records as the record chunks the Norway runner would send.
    - Its new expected chunk and manifest hashes are derived offline from the pre-change fixture output on that same basis, with only the retired `'recent'` chunk, its count key and the `recent_*` diagnostics removed. They are not regenerated from release 1's output, which would accept accidental changes to other rows.
  - The records digest and the filter fingerprint stay exactly as they are.
- **Connector tests:**
  - `aggregate` / `parity` / `artportalen connector` tests drop the recent assertions
  - a payload has no `recent`
  - no `recent_*` notes or snapshot keys
- **Restricted rows in the route data (CODEX1 F3):**
  - The `/forecast/species` load result is checked for a restricted fixture row.
  - Its sighting number, locality, point and observer appear nowhere in the serialized data, not only nowhere in the DOM.
  - A Norwegian link-less row that has a point gets the same cut and the neutral label (F4).
- **County-only and municipality-only place lines** are tested (F7).
- **Contract tests:** `contract.test.ts:103–117` uses `'recent'` rows to exercise the shared date, point and URL validation. Those cases move to `records` and `localities` rows, because the `'recent'` parser goes in release 1.
- **FK-safe cleanup in `reports-db.test.ts` (CODEX1 round 10 F3).** Its cleanup at `:119–134` deletes places and loads. With records and taxa fixtures added, it first deletes owned `external_records`, then owned `external_taxa`, and only then places and loads (`0097_external_records.sql:55, 116–121`). An after-suite assertion checks that no owned row is left in either table.
- **The records-only unmatched regression (CODEX1 round 10 F4).** `ingest-db.test.ts:1078–1098` has fixed October 2026 record dates, while the window comes from the database clock (`:98–99`).
  - All three records get `WINDOW_END + 1 day` and are told apart by their existing ids (CODEX1 round 19 F1). On the first day of a UTC month that is the only legal post-window date that a `through` ≤ the retrieval day can cover.
  - The fixture's `through` is that day.
  - It is checked with a first-of-month clock.
  - `aggregatesFor` is not applied to them, and the test asserts the pair has zero `taxon_month` rows before checking its unmatched count and override. So the record-only branch in `taxa.ts:328–343` is what's tested.
- **Two direct SQL reads (CODEX1 round 2 F6):**
  - `artsobs/connector-db.test.ts:249–253` reads the old published table; it is ported to `external_records` in release 1.
  - The `ingest-db.test.ts:292–303` `stagingRows` helper loses its `external_stage_recent` arm in release 2.
- **Every test manifest builder emits an explicit `records` count equal to the records it sends (CODEX1 rounds 4 F3, 9 F3).** It is 0 only for fixtures with no counted reports; the rest get records as in Fixtures above. The builders:
  - `refresh-db.test.ts:173–207` and `:283–303`
  - `ingest-db.test.ts:537–549` and `:1310–1316`
  - the shared `ingest-db` helpers
- Only the legacy refusal case leaves the key out. The swap, alert and error-path assertions still have to be reached, so each test keeps its existing expectation.
- **The shared ingest fixture (CODEX1 round 3 F4).** `ingest-db.test.ts:240–265` sends non-empty recent rows and no records, so release 1 would refuse it.
  - The common fixture moves to records plus taxa, with no recent.
  - A small legacy fixture sends a `'recent'` chunk and gets the 422 (cross-version cases above).
  - The direct reads of the old table at `:432`, `:729`, `:741`, `:842` and `:1169` move to `external_records` and `external_taxa`.
  - The taxon-conflict case (`:752–758`) and the observer-policy case (`:831–842`) are rebuilt on records and taxa, so they still exercise published data.
  - **One owner per chunk id (CODEX1 round 5 F5).** `sendAll` takes per-call overrides, `{ taxa?: false | rows, records?: false | rows }`.
    - Tests that send their own `taxa-1` / `records-1` call it with `false` for those kinds, so the same id is never sent twice with different content. That case gets a 409 `chunk_conflict` (`lifecycle.ts:589–595`).
    - Those tests are at `:941–949`, `:1041–1045` and `:1061–1065`.
    - Their exact record counts and finish-time observer checks stay as they are.
- **Cleanup lists:** in release 2, the `clean()` lists in `refresh-db`, `connector-db`, `ingest-db`, `reports-db`, `taxonomy-sources-db` and `where-when-db` (`:107`) drop `external_recent_reports`. In release 1 they keep it, since the table exists.
- **The GET forms:** month → window, window → month, Back, and a no-JS submission each keep both parameters.
- **Gates (CODEX1 round 7 F4, per `docs/agent-development-guide.md:303–315, 369–377`):**
  - `npm run check`, `npm run build`, `git diff --check` and the full suite
  - browser passes of the species card on a real dev:test server with owned fixtures:
    - Chromium and WebKit (Playwright) at desktop width, at 390 px and at 320 px (CODEX1 round 31 F2, agent guide `:213, 307`), with no sideways scroll. At 320 px the Window form is usable and the longest partial-coverage caption wraps without overflow.
    - all 5 themes
    - keyboard only: Tab to the select, change it with the arrow keys, and the list updates with focus kept
    - Mobile Safari in the iOS Simulator (agent guide §6C), because a native select on touch is the touch-sensitive part
  - each pass checks through a real change and Back:
    - the selected option and the rendered rows (dates, the count line, a restricted row's label)
    - `month` kept, and Back restoring the earlier choice and rows.
- Tests own their fixtures, per the agent guide.

## Out of scope
- Showing the blurred location, locality or observer of restricted Swedish reports (option B, declined).
- Any other surface (near-card, Where and when, county reports page). They already read `external_records` or aggregates.

## Implementation notes (release 1, 2026-11-28)

**Where the code differs from the plan, and why:**
- **Coarse map query.** The server sends a `coarse` flag and the report's `municipality`, with the county when it is null, instead of a ready-made `mapQuery` string. The component builds the query with its existing `placeQuery`, so the page's region and country names are unchanged. The level is never lost, which was the point of CODEX1 round 36 F2. Locality never reaches a coarse query, and render tests assert the actual hrefs.
- **No new index.** Timed on birds_test (SE-F, 175k records) with the planned index (14 MB there; about 80 MB at prod scale):

  | Query | Without index | With index |
  |---|---|---|
  | Blackbird, 10 newest (first run / warm) | 29 / 7 ms | 8 / 3.5 ms |
  | Blackbird, 90-day window of 50 rows (first run / warm) | 9 / 1.8 ms | 4 / 0.9 ms |
  | Common Buzzard (2 taxa), 10 newest (first run / warm) | 12 / 5.5 ms | 8 / 3.4 ms |

  Prod without the index was 58 ms warm and 135 ms cold for SE-AB Blackbird. The gain is real but small next to the page's other reads, while every load's records swap would maintain the index. So it is left out, and can be added later as its own concurrent migration.
- **One Window choice for every card** on the page (as planned). If a page ever shows two cards for one county, changing the choice also grows the card above and moves the view. Every county has one source today.

**Measured:**
- **Connector peak heap,** on identical synthetic input: 600k records with a Stockholm-like spring peak, fed through `CountyAggregate`, sampled every 50k records. Pre-change code (ffcb9d3): 466 MB. Release 1: 220 MB. This is informational only; a real SE-AB load will differ.
- **Norway parity hashes** for the chunks and the manifest were derived from the ffcb9d3 code in a separate worktree, with only the retired recent parts removed. The records digest and the filter fingerprint are unchanged.

**Browser:**
- **Automated (Playwright),** on owned fixtures in Chromium and WebKit, 45 checks:
  - captions and the year on each row
  - choosing the window, with `month` kept and month links keeping `latest`
  - Back
  - keyboard type-ahead, with focus kept on the select
  - 1280, 390 and 320 px with no sideways scroll and a select at least 48 px tall
  - all 5 themes
  - no-JS Show and Reload keeping the card, the window and the parameters, with no action selector in the hidden inputs
- **iOS Simulator (Mobile Safari):** the native picker opens with all 5 choices, there is no zoom, and choosing Last 60 days reloads the lists.
- **Still outstanding:** a check on a physical iPhone.
