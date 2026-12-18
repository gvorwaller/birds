<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { enhance } from "$app/forms";
  import { page } from "$app/state";
  import { onMount, untrack } from "svelte";
  import {
    isWorkerControlTransitioning,
    nextIntervalMs,
    POLL_ACTIVE_MS,
  } from "$lib/job-poll-core";
  import { meterDollars } from "$lib/ai-meter";
  import type { AdminLiveStatus } from "$server/admin-status";
  import CollapsibleCard from "$components/CollapsibleCard.svelte";
  import TagsPanel from "$components/admin/TagsPanel.svelte";
  import UsagePanel from "$components/admin/UsagePanel.svelte";
  import SystemHealthPanel from "$components/admin/SystemHealthPanel.svelte";
  import EbirdTrafficPanel from "$components/admin/EbirdTrafficPanel.svelte";
  import SlowPagesPanel from "$components/admin/SlowPagesPanel.svelte";
  import StuckPagesPanel from "$components/admin/StuckPagesPanel.svelte";
  import ServerFreezesPanel from "$components/admin/ServerFreezesPanel.svelte";
  import SourcesPanel from "$components/admin/SourcesPanel.svelte";
  import TaxonomyPanel from "$components/admin/TaxonomyPanel.svelte";
  import type { ActionData, PageData } from "./$types";

  let { data, form }: { data: PageData; form: ActionData } = $props();
  let nudgeBusy = $state(false);
  let workerPauseBusy = $state(false);
  let refreshBusy = $state(false);
  let manualRefreshError = $state<string | null>(null);
  let liveRefreshError = $state<string | null>(null);
  let liveStatus = $state<AdminLiveStatus | null>(null);
  let liveFamilies = $derived(liveStatus?.families ?? data.families);
  let liveWorker = $derived(liveStatus?.worker ?? data.worker);
  let liveJobs = $derived(liveStatus?.jobs ?? data.jobs);
  let lastRefreshedAt = $derived(liveStatus?.now ?? data.now);
  let liveTimer: ReturnType<typeof setTimeout> | null = null;
  let liveAbort: AbortController | null = null;
  let mounted = false;

  // AI & Cost tab (docs/2026-08-26-admin-ai-tab-ui-AGY.md). Tab choice is
  // purely local UI state — the status poller above never reads it, so
  // switching tabs never pauses live worker polling.
  type Surface = "enrichment" | "familyEnrichment" | "guidance" | "tagDraft";
  const ADMIN_TABS = ["status", "ai", "tags", "users", "sources", "taxonomy", "health", "metrics"] as const;
  type AdminTab = (typeof ADMIN_TABS)[number];
  // ?tab=tags lets a tag page's back link land on the Tags tab.
  const requestedTab = page.url.searchParams.get("tab");
  let activeTab = $state<AdminTab>(
    ADMIN_TABS.includes(requestedTab as AdminTab) ? (requestedTab as AdminTab) : "status",
  );
  function onAdminTabKeydown(event: KeyboardEvent) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const current = ADMIN_TABS.indexOf(activeTab);
    const next = event.key === "Home"
      ? 0
      : event.key === "End"
        ? ADMIN_TABS.length - 1
        : (current + (event.key === "ArrowRight" ? 1 : -1) + ADMIN_TABS.length) % ADMIN_TABS.length;
    activeTab = ADMIN_TABS[next];
    queueMicrotask(() => document.getElementById(`admin-tab-${activeTab}`)?.focus());
  }

  // Server health tab (td-7739c2): 7-day memory chart, one line per process,
  // with each process's PM2 restart limit drawn as a dashed line.
  const CHART_W = 640;
  const CHART_H = 160;
  function healthChart(proc: "web" | "worker") {
    const h = data.health;
    if (!h) return null;
    const points = h.history.filter((p) => p.process === proc);
    const limit = h.limits[proc];
    const end = Date.parse(h.now);
    const start = end - h.retentionDays * 86_400_000;
    const top = Math.max(limit * 1.1, ...points.map((p) => p.rssMb));
    const x = (t: number) => Math.max(0, Math.min(CHART_W, ((t - start) / (end - start)) * CHART_W));
    const y = (v: number) => CHART_H - (v / top) * CHART_H;
    const line = (key: "rssMb" | "heapUsedMb") =>
      points.map((p) => `${x(Date.parse(p.at)).toFixed(1)},${y(p[key]).toFixed(1)}`).join(" ");
    return {
      rss: line("rssMb"),
      heap: line("heapUsedMb"),
      limitY: y(limit).toFixed(1),
      limit,
      peak: points.reduce((m, p) => Math.max(m, p.rssMb), 0),
      count: points.length,
    };
  }
  function fmtUptime(seconds: number): string {
    const d = Math.floor(seconds / 86400);
    const hh = Math.floor((seconds % 86400) / 3600);
    const mm = Math.floor((seconds % 3600) / 60);
    return d > 0 ? `${d} d ${hh} h` : hh > 0 ? `${hh} h ${mm} min` : `${mm} min`;
  }
  const fmtWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  type HealthRun = NonNullable<PageData["health"]>["runs"][number];
  function isCurrentRun(run: HealthRun): boolean {
    if (run.process === "web") {
      return !!data.health && run.pid === data.health.web.pid && run.startedAt === data.health.web.startedAt;
    }
    return !!data.health && liveWorker.alive && run.pid === liveWorker.pid && run.startedAt === data.health.worker?.startedAt;
  }
  function runEnd(run: HealthRun): string {
    if (isCurrentRun(run)) return "Running";
    return run.endReason === "graceful shutdown" ? "Clean shutdown" : "Unknown";
  }
  const SURFACES: { key: Surface; title: string; blurb: string }[] = [
    { key: "familyEnrichment", title: "Family descriptions", blurb: "Drafting and source checks; Sonnet 5 or Opus 5" },
    { key: "enrichment", title: "Enrichment", blurb: "worker batch jobs" },
    { key: "guidance", title: "Guidance", blurb: "live trip requests" },
    { key: "tagDraft", title: "Tag rules", blurb: "AI drafts of tag rules (Tags tab); rare, may retry once if a draft fails validation" },
  ];
  let modelModal = $state<{ surface: Surface; model: string } | null>(null);
  let setModelBusy = $state(false);
  let compareSpecies = $state("");
  let selectedCompareModels = $state<string[]>([]);
  let compareBusy = $state(false);

  function modelEntry(id: string) {
    return data.ai.models.find((m) => m.id === id);
  }
  function surfaceTitle(surface: Surface): string {
    return SURFACES.find((s) => s.key === surface)?.title ?? surface;
  }
  function openModelModal(surface: Surface, model: string) {
    if (model === data.ai.current[surface]) return;
    modelModal = { surface, model };
  }

  function stopLiveRefresh() {
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = null;
    liveAbort?.abort();
    liveAbort = null;
  }

  function scheduleLiveRefresh() {
    if (!mounted) return;
    if (liveTimer) clearTimeout(liveTimer);
    const delay = isWorkerControlTransitioning(liveWorker)
      ? POLL_ACTIVE_MS
      : nextIntervalMs(liveJobs) ?? (liveWorker.alive && !liveWorker.pauseRequested && !liveFamilies.paused ? 15_000 : null);
    liveTimer = delay == null ? null : setTimeout(refreshLiveStatus, delay);
  }

  async function refreshLiveStatus() {
    liveTimer = null;
    const controller = new AbortController();
    liveAbort = controller;
    try {
      const res = await fetch("/api/admin/status", {
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(String(res.status));
      const current = (await res.json()) as AdminLiveStatus;
      if (controller.signal.aborted) return;
      liveStatus = current;
      liveRefreshError = null;
    } catch {
      if (!controller.signal.aborted) {
        liveRefreshError =
          "Live status could not refresh; showing the last successful update.";
      }
    } finally {
      if (liveAbort === controller) liveAbort = null;
      if (!controller.signal.aborted) scheduleLiveRefresh();
    }
  }

  async function refreshAll() {
    refreshBusy = true;
    manualRefreshError = null;
    stopLiveRefresh();
    try {
      await invalidateAll();
      // Event rows are fetched separately from page data. Discard them so a
      // later expansion cannot display pre-refresh history.
      openEvents = {};
    } catch {
      manualRefreshError =
        "Refresh failed. The previous Admin snapshot is still shown.";
    } finally {
      refreshBusy = false;
      scheduleLiveRefresh();
    }
  }

  // Form actions and a successful full invalidate replace PageData. Keep the
  // lightweight live view aligned with that authoritative snapshot.
  $effect(() => {
    data.now;
    liveStatus = null;
    if (mounted) untrack(scheduleLiveRefresh);
  });

  onMount(() => {
    mounted = true;
    scheduleLiveRefresh();
    return () => {
      mounted = false;
      stopLiveRefresh();
    };
  });

  // Per-job event log, fetched on expand via the existing API.
  let openEvents = $state<Record<number, { at: string; action: string; details: unknown }[] | "loading" | "error">>({});
  async function toggleEvents(jobId: number) {
    if (openEvents[jobId]) {
      const next = { ...openEvents };
      delete next[jobId];
      openEvents = next;
      return;
    }
    openEvents = { ...openEvents, [jobId]: "loading" };
    try {
      const res = await fetch(`/api/jobs/${jobId}/events`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as {
        events: { at: string; action: string; details: unknown }[];
      };
      openEvents = { ...openEvents, [jobId]: body.events };
    } catch {
      openEvents = { ...openEvents, [jobId]: "error" };
    }
  }

  function ago(iso: string | null): string {
    if (!iso) return "never";
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 90) return `${s} s ago`;
    if (s < 5400) return `${Math.round(s / 60)} min ago`;
    if (s < 129600) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  }
  function fmt(iso: string | Date | null): string {
    return iso
      ? new Date(iso).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : "—";
  }
  function fmtDuration(ms: number | null): string {
    if (ms == null) return "—";
    if (ms < 1000) return "<1 s";
    const s = Math.round(ms / 1000);
    return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
  }
  function compactJson(v: unknown): string {
    if (v == null) return "";
    const s = JSON.stringify(v);
    return s.length > 300 ? `${s.slice(0, 300)}…` : s;
  }

  // AI & Cost formatting helpers ----------------------------------------
  /** Dollars dominant, never $0.00 for a real nonzero spend (compare calls
   * run $0.002-$0.01) and never NaN. */
  function fmtDollars(d: number | null): string {
    if (d == null || !Number.isFinite(d)) return "—";
    if (d > 0 && d < 0.01) return `$${d.toPrecision(2)}`;
    return `$${d.toFixed(2)}`;
  }
  function fmtMeterDollars(dollars: number, unpricedAttempts: number): string {
    return fmtDollars(meterDollars(dollars, unpricedAttempts));
  }
  function fmtTok(n: number | null): string {
    if (n == null) return "—";
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return `${n}`;
  }
  function fmtRatePair(m: { inPerMTok: number | null; outPerMTok: number | null }): string {
    if (m.inPerMTok == null || m.outPerMTok == null) return "Rate unavailable";
    return `${fmtDollars(m.inPerMTok)} / ${fmtDollars(m.outPerMTok)} per MTok`;
  }
  function costMultiplierText(
    curr: { inPerMTok: number | null } | undefined,
    next: { inPerMTok: number | null } | undefined,
  ): string {
    if (!curr?.inPerMTok || !next?.inPerMTok) return "Cost comparison unavailable for this pair.";
    const ratio = next.inPerMTok / curr.inPerMTok;
    if (!Number.isFinite(ratio) || ratio <= 0) return "Cost comparison unavailable for this pair.";
    if (Math.abs(ratio - 1) < 0.05) return "About the same input cost per token.";
    const magnitude = ratio >= 1 ? ratio : 1 / ratio;
    const shown = magnitude >= 10 ? Math.round(magnitude) : Math.round(magnitude * 10) / 10;
    return ratio > 1 ? `~${shown}× input cost increase.` : `~${shown}× input cost decrease.`;
  }
</script>

<svelte:head>
  <title>Admin · Birds</title>
</svelte:head>

<div class="page">
  <div class="head">
    <h1>Admin</h1>
    <div class="refresh-controls">
      <span class="muted" aria-live="polite">Updated {fmt(lastRefreshedAt)}</span>
      <button
        type="button"
        class="secondary"
        disabled={refreshBusy}
        aria-busy={refreshBusy}
        onclick={refreshAll}
      >
        {refreshBusy ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  </div>
  {#if manualRefreshError}
    <p class="error" role="alert">{manualRefreshError}</p>
  {/if}
  {#if liveRefreshError}
    <p class="error" role="alert">{liveRefreshError}</p>
  {/if}

  <div class="seg" role="tablist" aria-label="Admin section">
    <button
      type="button"
      role="tab"
      id="admin-tab-status"
      aria-controls="admin-panel-status"
      aria-selected={activeTab === "status"}
      tabindex={activeTab === "status" ? 0 : -1}
      class:active={activeTab === "status"}
      onclick={() => (activeTab = "status")}
      onkeydown={onAdminTabKeydown}
    >
      Status
    </button>
    <button
      type="button"
      role="tab"
      id="admin-tab-ai"
      aria-controls="admin-panel-ai"
      aria-selected={activeTab === "ai"}
      tabindex={activeTab === "ai" ? 0 : -1}
      class:active={activeTab === "ai"}
      onclick={() => (activeTab = "ai")}
      onkeydown={onAdminTabKeydown}
    >
      AI &amp; Cost
    </button>
    <button
      type="button"
      role="tab"
      id="admin-tab-tags"
      aria-controls="admin-panel-tags"
      aria-selected={activeTab === "tags"}
      tabindex={activeTab === "tags" ? 0 : -1}
      class:active={activeTab === "tags"}
      onclick={() => (activeTab = "tags")}
      onkeydown={onAdminTabKeydown}
    >
      Tags
    </button>
    <button
      type="button"
      role="tab"
      id="admin-tab-users"
      aria-controls="admin-panel-users"
      aria-selected={activeTab === "users"}
      tabindex={activeTab === "users" ? 0 : -1}
      class:active={activeTab === "users"}
      onclick={() => (activeTab = "users")}
      onkeydown={onAdminTabKeydown}
    >
      Users
    </button>
    <button
      type="button"
      role="tab"
      id="admin-tab-sources"
      aria-controls="admin-panel-sources"
      aria-selected={activeTab === "sources"}
      tabindex={activeTab === "sources" ? 0 : -1}
      class:active={activeTab === "sources"}
      onclick={() => (activeTab = "sources")}
      onkeydown={onAdminTabKeydown}
    >
      Sources
    </button>
    <button
      type="button"
      role="tab"
      id="admin-tab-taxonomy"
      aria-controls="admin-panel-taxonomy"
      aria-selected={activeTab === "taxonomy"}
      tabindex={activeTab === "taxonomy" ? 0 : -1}
      class:active={activeTab === "taxonomy"}
      onclick={() => (activeTab = "taxonomy")}
      onkeydown={onAdminTabKeydown}
    >
      Taxonomy
    </button>
    <button
      type="button"
      role="tab"
      id="admin-tab-health"
      aria-controls="admin-panel-health"
      aria-selected={activeTab === "health"}
      tabindex={activeTab === "health" ? 0 : -1}
      class:active={activeTab === "health"}
      onclick={() => (activeTab = "health")}
      onkeydown={onAdminTabKeydown}
    >
      Server health
    </button>
    <button
      type="button"
      role="tab"
      id="admin-tab-metrics"
      aria-controls="admin-panel-metrics"
      aria-selected={activeTab === "metrics"}
      tabindex={activeTab === "metrics" ? 0 : -1}
      class:active={activeTab === "metrics"}
      onclick={() => (activeTab = "metrics")}
      onkeydown={onAdminTabKeydown}
    >
      Metrics
    </button>
  </div>

  {#if activeTab === "status"}
  <div id="admin-panel-status" role="tabpanel" aria-labelledby="admin-tab-status">
  <section class="card family-enrichment" aria-labelledby="family-enrichment-heading">
      <h2 id="family-enrichment-heading">Family descriptions</h2>
      <p>{liveFamilies.ready} of {liveFamilies.total} families have descriptions · {liveFamilies.pending} awaiting enrichment · {liveFamilies.noSource} without a usable source · {liveFamilies.errors} needing retry.</p>
      <p>{liveFamilies.paused ? 'Family enrichment is paused.' : liveFamilies.blocked_until && Date.parse(liveFamilies.blocked_until)>Date.now() ? 'Family enrichment is waiting for a service cooldown.' : 'Family enrichment is automatic.'} {liveFamilies.reason ?? ''}</p>
      <p class="muted">Uses its own Family descriptions model setting in AI &amp; Cost (Sonnet 5 by default). Pause takes effect after the current call. The main worker pause also applies.</p>
      <form method="POST" action="?/family_enrichment" use:enhance>
        <button name="intent" value={liveFamilies.paused ? 'resume' : 'pause'}>{liveFamilies.paused ? 'Resume family enrichment' : 'Pause family enrichment'}</button>
        <button class="secondary" name="intent" value="retry">Retry family gaps</button>
      </form>
      {#if form?.kind === 'family_enrichment'}<p role="status">{'error' in form ? form.error : form.message}</p>{/if}
      {#if liveFamilies.issues.length}
        <details><summary>Families needing attention ({liveFamilies.issues.length})</summary>
          <form method="POST" action="?/family_enrichment" use:enhance>
            {#each liveFamilies.issues as issue}
              <div class="family-issue"><label><input type="checkbox" name="family_code" value={issue.code} /> Select {issue.name}</label>
                <p><a href={'/taxonomy?family='+encodeURIComponent(issue.code)}>{issue.name}</a>: {issue.error} · Next retry {issue.nextAttempt ? new Date(issue.nextAttempt).toLocaleString() : 'pending'}</p>
              </div>
            {/each}
            <button name="intent" value="retry_selected">Retry selected family gaps</button>
          </form>
        </details>
      {/if}
    </section>

    <CollapsibleCard id="worker" title="Worker">
    {#if data.startupsLastHour > 3}
      <p class="error">
        ⚠ {data.startupsLastHour} worker startups in the last hour — likely a
        crash loop. Check <code>pm2 logs birds-worker</code>.
      </p>
    {/if}
    {#if !liveWorker.alive}
      <p class="error">
        Worker is {liveWorker.heartbeatAt ? "stale" : "not started"} — last
        heartbeat {ago(liveWorker.heartbeatAt)}. Queued loads wait until it
        returns.
      </p>
    {/if}
    <div class="tablewrap">
      <table>
        <tbody>
          <tr><th>State</th><td>
            <span class="badge" data-color={!liveWorker.alive ? "error" : liveWorker.pauseRequested ? "busy" : "ok"}>
              {liveWorker.alive
                ? liveWorker.state === "paused"
                  ? "paused"
                  : liveWorker.pauseRequested
                    ? "pause requested"
                    : (liveWorker.state ?? "unknown")
                : "down"}
            </span>
          </td></tr>
          <tr><th>Heartbeat</th><td>{ago(liveWorker.heartbeatAt)}</td></tr>
          <tr><th>Started</th><td>{fmt(liveWorker.startedAt)} ({ago(liveWorker.startedAt)})</td></tr>
          <tr><th>PID / version</th><td>{liveWorker.pid ?? "—"} · {liveWorker.version ?? "—"}</td></tr>
          <tr><th>Current job</th><td>{liveWorker.currentJobId ?? "idle"}</td></tr>
        </tbody>
      </table>
    </div>
    <form
      method="POST"
      action="?/set_worker_pause"
      class="worker-control"
      use:enhance={() => {
        workerPauseBusy = true;
        return async ({ update }) => {
          try {
            await update();
          } finally {
            workerPauseBusy = false;
          }
        };
      }}
    >
      <input type="hidden" name="intent" value={liveWorker.pauseRequested ? "resume" : "pause"} />
      <button
        type="submit"
        class:resume={liveWorker.pauseRequested}
        disabled={workerPauseBusy || !liveWorker.alive}
        aria-busy={workerPauseBusy}
      >
        {workerPauseBusy
          ? "Updating…"
          : liveWorker.pauseRequested
            ? "▶ Resume worker"
            : "⏸ Pause worker"}
      </button>
      <span class="muted">
        Pause finishes the current species or location, preserves its job, and stops before the next unit.
      </span>
    </form>
    {#if form?.kind === "worker_pause" && "message" in form && form.message}
      <p class="ok">{form.message}</p>
    {/if}
    {#if form?.kind === "worker_pause" && "error" in form && form.error}
      <p class="error" role="alert">{form.error}</p>
    {/if}
    <form
      method="POST"
      action="?/preview_enrichment"
      class="nudge"
      use:enhance={() => {
        nudgeBusy = true;
        return async ({ update }) => {
          await update();
          nudgeBusy = false;
        };
      }}
    >
      <label class="nudge-model">
        <span>Model for this enrichment run</span>
        <select name="model" value={data.ai.current.enrichment} required>
          {#each data.ai.models as model (model.id)}
            <option value={model.id}>{model.label}</option>
          {/each}
        </select>
      </label>
      <button type="submit" disabled={nudgeBusy}>
        {nudgeBusy ? "Checking…" : "Preview enrichment scan"}
      </button>
      <span class="muted">
        Read-only preview: nothing is queued and the model is not changed
        until you approve the exact scope.
      </span>
    </form>
    {#if form?.kind === "enrichment_preview" && "preview" in form && form.preview}
      <section class="approval" aria-labelledby="enrichment-approval-heading">
        <h3 id="enrichment-approval-heading">Approve this enrichment run?</h3>
        {#if "error" in form && form.error}<p class="error" role="alert">{form.error}</p>{/if}
        <p><strong>Current coverage ({form.preview.coverage.eligible} eligible species):</strong> Wikipedia {form.preview.coverage.wikiComplete} complete / {form.preview.coverage.wikiAttempted} attempted; confusion {form.preview.coverage.inatComplete} complete / {form.preview.coverage.inatAttempted} attempted; AI {form.preview.coverage.aiComplete} complete / {form.preview.coverage.aiAttempted} attempted; media {form.preview.coverage.mediaComplete} complete / {form.preview.coverage.mediaAttempted} attempted.</p>
        <p><strong>{form.preview.candidates} work items</strong>: {form.preview.wikiCandidates} Wikipedia, {form.preview.inatCandidates} confusion sourcing, {form.preview.aiCandidates} AI-only, and {form.preview.mediaCandidates} media.</p>
        <p><strong>Model:</strong> {form.modelLabel}. Up to {form.preview.maxAiCalls} AI calls could be attempted; the exact spend is uncertain because source availability, prompt size, output size, retries, and fallbacks vary.</p>
        {#if form.rate}
          <p class="muted">Current list price: ${form.rate.inPerMTok}/million input tokens and ${form.rate.outPerMTok}/million output tokens. This is a rate, not a promised total.</p>
        {:else}
          <p class="muted">No reliable price is available for this model; spend is explicitly unknown.</p>
        {/if}
        <p class="muted">The worker Pause control above remains available after approval, and queued jobs retain their Cancel controls.</p>
        <form method="POST" action="?/nudge_enrichment" use:enhance>
          <input type="hidden" name="approval" value="approve-enrichment" />
          <input type="hidden" name="model" value={form.model} />
          <input type="hidden" name="expected_candidates" value={form.preview.candidates} />
          <input type="hidden" name="expected_scope" value={form.preview.scopeToken} />
          <button type="submit" class="danger">Approve and queue this run</button>
        </form>
      </section>
    {/if}
    {#if form?.kind === "nudge" && "message" in form && form.message}
      <p class="ok">{form.message}</p>
    {/if}
    {#if form?.kind === "nudge" && "error" in form && form.error}
      <p class="error" role="alert">{form.error}</p>
    {/if}
    <details>
      <summary>Status history ({data.workerHistory.length})</summary>
      <div class="tablewrap">
        <table>
          <thead><tr><th>When</th><th>State</th><th>PID</th><th>Version</th><th>Note</th></tr></thead>
          <tbody>
            {#each data.workerHistory as h (h.id)}
              <tr>
                <td>{fmt(h.at)}</td>
                <td>{h.state}</td>
                <td>{h.pid ?? "—"}</td>
                <td>{h.version ?? "—"}</td>
                <td>{h.note ?? ""}{h.current_job_id ? ` (job ${h.current_job_id})` : ""}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </details>
  </CollapsibleCard>

  <CollapsibleCard id="jobs" title="Jobs" badge={liveJobs.length}>
    <ul class="jobs">
      {#each liveJobs as j (j.id)}
        {@const ev = openEvents[j.id]}
        <li>
          <div class="jobhead">
            <strong>#{j.id} {j.displayName}</strong>
            <span class="badge" data-color={j.statusColor}>{j.status}</span>
            {#if j.requestedByName}<span class="muted">by {j.requestedByName}</span>{/if}
            <span class="muted">{fmt(j.enqueuedAt)} · {fmtDuration(j.durationMs)}</span>
            <button type="button" class="linkish" onclick={() => toggleEvents(j.id)}>
              {openEvents[j.id] ? "hide events" : "events"}
            </button>
          </div>
          <div class="jobmeta muted">
            attempt {j.attempts}/{j.maxAttempts}
            {#if j.nextRetryAt}· retry at {fmt(j.nextRetryAt)}{/if}
            {#if j.cancelRequested}· cancel requested{/if}
            {#if j.progress && "unitsTotal" in j.progress}
              · {j.progress.unitsDone ?? 0}/{j.progress.unitsTotal} units
              {#if (j.progress.unitsFailed ?? 0) > 0}· {j.progress.unitsFailed} failed{/if}
              {#if (j.progress.unitsSkipped ?? 0) > 0}· {j.progress.unitsSkipped} skipped{/if}
            {/if}
          </div>
          {#if j.error}<p class="error">{j.error}</p>{/if}
          {#if j.result != null}
            <p class="mono muted">{compactJson(j.result)}</p>
          {/if}
          {#if ev === "loading"}
            <p class="muted">Loading events…</p>
          {:else if ev === "error"}
            <p class="error">Could not load events.</p>
          {:else if Array.isArray(ev)}
            <div class="tablewrap">
              <table>
                <thead><tr><th>At</th><th>Action</th><th>Details</th></tr></thead>
                <tbody>
                  {#each ev as e (e.at + e.action)}
                    <tr>
                      <td class="nowrap">{fmt(e.at)}</td>
                      <td>{e.action}</td>
                      <td class="mono">{compactJson(e.details)}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </CollapsibleCard>

  <CollapsibleCard id="attempts" title="Recent fetch attempts" badge={data.attempts.length}>
    <div class="tablewrap">
      <table>
        <thead><tr><th>Location</th><th>Status</th><th>Error</th><th>When</th></tr></thead>
        <tbody>
          {#each data.attempts as a (a.loc_code + a.last_attempt_at)}
            <tr>
              <td>
                <strong>{a.loc_name ?? a.loc_code}</strong>
                <span class="code">{a.loc_code}{a.region_code ? ` · ${a.region_code}` : ""}</span>
              </td>
              <td>
                <span class="badge" data-color={a.status === "ok" ? "ok" : "error"}>{a.status}</span>
              </td>
              <td class="errcell">{a.error ?? ""}</td>
              <td class="nowrap">{fmt(a.last_attempt_at)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </CollapsibleCard>

  {#if data.hotspotCoordinates}
    {@const hc = data.hotspotCoordinates}
    <CollapsibleCard id="hotspot-coordinates" title="Hotspot coordinates" badge={hc.missing}>
      <p>
        Downloaded hotspots without eBird's official hotspot coordinates:
        <strong>{hc.missing}</strong> of {hc.downloaded}.
        {#if hc.noCoordinates > 0}
          {hc.noCoordinates} of them have no coordinates at all, so the map
          searches can't find them yet.
        {/if}
      </p>
      <p>
        World hotspot catalog: <strong>{hc.catalog.loaded}</strong> of {hc.catalog.units}
        regions loaded ({hc.catalog.hotspots.toLocaleString()} hotspots){hc.catalog.split > 0
          ? `; ${hc.catalog.split} large ${hc.catalog.split === 1 ? "country is" : "countries are"} loaded state by state`
          : ""}.
        {#if hc.catalog.errors > 0}
          <span class="error">{hc.catalog.errors} {hc.catalog.errors === 1 ? "region" : "regions"} failed and will be retried after a day.</span>
        {/if}
        {#if hc.catalog.oldestLoadedAt}
          Each region is refreshed every 30 days (oldest {ago(hc.catalog.oldestLoadedAt)}).
        {/if}
        {hc.officialStored.toLocaleString()} hotspots have official coordinates saved,
        {hc.withState.toLocaleString()} of them with their state and
        {hc.withCounty.toLocaleString()} with their county.
      </p>
      <p class="muted">
        The Field Guide and Hotspots &amp; data map searches can only find
        hotspots whose coordinates are saved. A background check loads every
        eBird hotspot in every region, and each hotspot load saves its own
        official coordinates. Similar species on a species page uses the
        saved states to tell which state the page's place is in, and the
        Field Guide's eBird map links use the saved counties to open a
        county's map on its hotspots.
      </p>
      <p>
        {#if hc.repairQueued}
          The daily check is queued or running now.
        {:else if hc.lastRepair}
          Last check {ago(hc.lastRepair.finishedAt)}: {hc.lastRepair.status}{hc.lastRepair.outcome ? ` (${hc.lastRepair.outcome})` : ""}.
          {#if hc.lastRepair.status === "cancelled"}
            It runs again at the next daily check.
          {:else if hc.lastRepair.status === "succeeded" && ["capped", "deferred", "upstream"].includes(hc.lastRepair.outcome ?? "")}
            It stopped before finishing and continues within the hour.
          {/if}
        {:else}
          No check has run yet.
        {/if}
        {#if !hc.hasCredential}
          <span class="error">It needs an admin account with an eBird API key (Settings) before it can run.</span>
        {/if}
      </p>
      {#if hc.missesTotal > 0}
        <p>
          eBird no longer has {hc.missesTotal} downloaded {hc.missesTotal === 1 ? "hotspot" : "hotspots"}
          (checked again after 30 days){hc.missesTotal > hc.misses.length
            ? ` — the first ${hc.misses.length} by name:`
            : ":"}
        </p>
        <div class="tablewrap">
          <table>
            <thead><tr><th>Hotspot</th><th>Why</th><th>Checked</th></tr></thead>
            <tbody>
              {#each hc.misses as m (m.locCode)}
                <tr>
                  <td>
                    <strong>{m.locName ?? m.locCode}</strong>
                    <span class="code">{m.locCode}</span>
                  </td>
                  <td>{m.reason === "gone" ? "eBird no longer has this hotspot" : "eBird no longer lists this as a hotspot"}</td>
                  <td class="nowrap">{ago(m.checkedAt)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </CollapsibleCard>
  {/if}

  <CollapsibleCard id="caches" title="Caches">
    <div class="tablewrap">
      <table>
        <thead><tr><th>Namespace</th><th>Entries</th><th>Oldest</th><th>Newest</th></tr></thead>
        <tbody>
          {#each data.cacheStats as c (c.ns)}
            <tr>
              <td>{c.ns}</td>
              <td>{c.n}</td>
              <td>{ago(c.oldest)}</td>
              <td>{ago(c.newest)}</td>
            </tr>
          {/each}
          <tr>
            <td>taxonomy</td>
            <td>{data.taxonomy.n}</td>
            <td colspan="2">refreshed {ago(data.taxonomy.newest)}</td>
          </tr>
          <tr>
            <td>gallery source</td>
            <td colspan="3">
              <span class="badge" data-color={data.gallerySource === "ok" ? "ok" : "error"}>
                {data.gallerySource}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </CollapsibleCard>
  </div>
  {:else if activeTab === "ai"}
  <div id="admin-panel-ai" role="tabpanel" aria-labelledby="admin-tab-ai">
  <CollapsibleCard id="usage" title="Usage meter">
    <p class="muted">
      The live status above updates worker state only — Refresh reloads this
      meter.
    </p>
    <div class="stat-grid">
      {#each [
        { key: "today", label: "Today", w: data.ai.usage.windows.today },
        { key: "d7", label: "7 days", w: data.ai.usage.windows.d7 },
        { key: "d30", label: "30 days", w: data.ai.usage.windows.d30 },
        { key: "all", label: "All-time", w: data.ai.usage.windows.all },
      ] as tile (tile.key)}
        <div class="stat-tile">
          <div class="stat-head">
            <span class="stat-label">{tile.label}</span>
            {#if tile.key === "today" && tile.w.dollars > data.ai.highBurnPerDayUsd}
              <span class="badge" data-color="warn">High burn</span>
            {/if}
          </div>
          <div class="stat-dollar">{fmtMeterDollars(tile.w.dollars, tile.w.unpricedAttempts)}</div>
          <div class="stat-sub muted">
            {tile.w.calls} call{tile.w.calls === 1 ? "" : "s"} ·
            {fmtTok(tile.w.inputTokens + tile.w.outputTokens)} tok
            {#if tile.w.unpricedAttempts > 0}· +{tile.w.unpricedAttempts} unpriced{/if}
          </div>
        </div>
      {/each}
    </div>
    {#if data.ai.usage.byModelPurpose.length > 0}
      <h3>Cost by model and purpose</h3>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Served model</th><th>Purpose</th><th>Calls</th><th>Attempts</th><th>Tokens</th><th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {#each data.ai.usage.byModelPurpose as cell ((cell.servedModel ?? "unknown") + ":" + cell.purpose)}
              <tr>
                <td>{cell.servedModel ?? "Unknown"}</td>
                <td>{cell.purpose}</td>
                <td>{cell.calls}</td>
                <td>{cell.attempts}</td>
                <td class="nowrap">{fmtTok(cell.inputTokens)} / {fmtTok(cell.outputTokens)}</td>
                <td class="nowrap">
                  {fmtMeterDollars(cell.dollars, cell.unpricedAttempts)}
                  {#if cell.unpricedAttempts > 0}
                    <span class="badge" data-color="warn">+{cell.unpricedAttempts} unpriced</span>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </CollapsibleCard>

  <CollapsibleCard id="model" title="Model choice">
    <p class="muted">
      Applies to future calls only — nothing already generated is
      regenerated.
    </p>
    {#if form?.kind === "set_model"}
      {#if "message" in form && form.message}
        <p class="ok">{form.message}</p>
      {/if}
      {#if "error" in form && form.error}
        <p class="error" role="alert">{form.error}</p>
      {/if}
    {/if}
    {#each SURFACES as surface (surface.key)}
      <div class="surface-section">
        <h3>{surface.title} <span class="muted">— {surface.blurb}</span></h3>
        <div class="model-options">
          {#each data.ai.models.filter(m => surface.key !== "familyEnrichment" || data.ai.familyModelIds.includes(m.id)) as m (m.id)}
            {@const isActive = m.id === data.ai.current[surface.key]}
            <button
              type="button"
              class="model-option"
              class:active={isActive}
              aria-pressed={isActive}
              onclick={() => openModelModal(surface.key, m.id)}
            >
              <div class="model-option-head">
                <span class="model-label">{m.label}</span>
                {#if isActive}<span class="badge" data-color="ok">Active</span>{/if}
              </div>
              <div class="model-rate muted">{fmtRatePair(m)}</div>
              <div class="model-desc muted">{m.description}</div>
            </button>
          {/each}
        </div>
      </div>
    {/each}
  </CollapsibleCard>

  <CollapsibleCard id="compare" title="Compare Lab">
    <p class="muted">
      Task-level apples-to-apples (same prompt, schema, answer budget;
      request params differ per model). Real spend — included in the meter
      above.
    </p>
    <form
      method="POST"
      action="?/run_compare"
      use:enhance={() => {
        compareBusy = true;
        return async ({ update }) => {
          await update();
          compareBusy = false;
        };
      }}
    >
      <label class="field">
        <span>Species code</span>
        <input
          type="text"
          name="species"
          bind:value={compareSpecies}
          placeholder="e.g. dowwoo"
          required
        />
      </label>
      {#if data.ai.quickPick.length > 0}
        <div class="quickpills">
          {#each data.ai.quickPick as q (q.code)}
            <button
              type="button"
              class="pill"
              class:active={compareSpecies === q.code}
              onclick={() => (compareSpecies = q.code)}
            >
              {q.comName}
            </button>
          {/each}
        </div>
      {/if}
      <div class="model-checks">
        {#each data.ai.models as m (m.id)}
          <label class="check">
            <input type="checkbox" name="models" value={m.id} bind:group={selectedCompareModels} />
            {m.label}
          </label>
        {/each}
      </div>
      <button
        type="submit"
        class="btn accent-solid"
        disabled={compareBusy || selectedCompareModels.length === 0}
      >
        {compareBusy
          ? `Benchmarking ${selectedCompareModels.length} model${selectedCompareModels.length === 1 ? "" : "s"} (~45s max)…`
          : "Run comparison"}
      </button>
    </form>

    {#if form?.kind === "compare"}
      {#if "ok" in form && form.ok}
        <h3 class="compare-result-title">Results for {form.speciesName} ({form.species})</h3>
        <div class="compare-grid">
          {#each form.columns as col (col.modelId)}
            <div class="compare-col" class:iserror={!col.ok}>
              <div class="compare-col-head">
                <strong>{col.label}</strong>
                {#if col.fallback}
                  <span class="badge" data-color="warn">Fallback: {col.servedModel}</span>
                {/if}
              </div>
              <div class="compare-metrics">
                <div class="metric-dollar">{fmtDollars(col.dollars)}</div>
                <div class="muted">{(col.durationMs / 1000).toFixed(1)} s</div>
                <div class="muted">
                  {fmtTok(col.inputTokens)} in · {fmtTok(col.outputTokens)} out
                  {#if col.thinkingTokens != null}({fmtTok(col.thinkingTokens)} thinking, incl. in out){/if}
                </div>
              </div>
              {#if col.ok}
                {#if col.fieldCraft}
                  <div class="compare-section">
                    <h4>Field Craft</h4>
                    <p>{col.fieldCraft}</p>
                  </div>
                {/if}
                {#if col.similar.length > 0}
                  <div class="compare-section">
                    <h4>Similar Species</h4>
                    <ul>
                      {#each col.similar as s (s.code)}
                        <li><strong>{s.comName}</strong> — {s.note}</li>
                      {/each}
                    </ul>
                  </div>
                {/if}
              {:else}
                <p class="error">{col.error}</p>
                {#if col.aborted}
                  <p class="abort-caption">Aborted calls may still incur provider cost.</p>
                {/if}
              {/if}
            </div>
          {/each}
        </div>
      {:else if "error" in form && form.error}
        <p class="error" role="alert">{form.error}</p>
      {/if}
    {/if}
  </CollapsibleCard>

  <CollapsibleCard id="calls" title="Recent calls">
    {#if data.ai.usage.stopReasons.length > 0 || data.ai.usage.errors.length > 0}
      <div class="chipsrow">
        {#each data.ai.usage.stopReasons as sr (sr.key ?? "null")}
          <span class="badge">{sr.key ?? "unknown"}: {sr.n}</span>
        {/each}
        {#each data.ai.usage.errors as er (er.key ?? "null")}
          <span class="badge" data-color="error">{er.key ?? "unknown error"}: {er.n}</span>
        {/each}
      </div>
    {/if}
    {#if data.ai.usage.recent.length === 0}
      <p class="muted">No AI calls recorded yet. Ledger begins on first API call.</p>
    {:else}
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th>When</th><th>Purpose</th><th>Species</th><th>Model</th><th>Tokens</th><th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {#each data.ai.usage.recent as r (r.callId)}
              <tr>
                <td class="nowrap">{fmt(r.at)}</td>
                <td>{r.purpose}</td>
                <td>{r.speciesCode ?? "—"}</td>
                <td>
                  {r.requestedModel}
                  {#if r.servedModel && r.servedModel !== r.requestedModel}
                    → {r.servedModel}
                  {/if}
                </td>
                <td class="nowrap">{fmtTok(r.inputTokens)} / {fmtTok(r.outputTokens)}</td>
                <td class="nowrap">
                  {#if r.dollars == null}
                    <!-- Two distinct null-dollar states (AGY): no tokens =
                         call died before a response (spend unknown); tokens
                         but no price = served model missing from the rate
                         table. Conflating them mislabels rate gaps as aborts. -->
                    {#if r.inputTokens == null}
                      <span>—</span>
                      <span class="badge" data-color="warn">
                        {r.httpStatus == null ? "cost unknown (aborted)" : "cost unknown"}
                      </span>
                    {:else}
                      <span>—</span> <span class="badge" data-color="warn">rate unavailable</span>
                    {/if}
                  {:else if r.billed === false}
                    <!-- "refusal" only when the API said so — any 0-output
                         event row used to get the refusal caption (GROK P2). -->
                    {#if r.stopReason === "refusal"}
                      <span class="badge" data-color="warn">$0.00 (refusal)</span>
                    {:else}
                      <span class="badge" data-color="warn">$0.00 (no output)</span>
                    {/if}
                  {:else}
                    {fmtDollars(r.dollars)}
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </CollapsibleCard>
  </div>
  {:else if activeTab === "tags"}
  <div id="admin-panel-tags" role="tabpanel" aria-labelledby="admin-tab-tags">
    {#if data.tagOverview && data.tagHealth}
      <TagsPanel
        overview={data.tagOverview}
        health={data.tagHealth}
        message={form && "kind" in form && form.kind === "tags" ? { ok: form.ok, text: form.message } : null}
      />
    {:else}
      <p class="error" role="alert">Tag data is unavailable right now.</p>
    {/if}
  </div>
  {:else if activeTab === "users"}
  <div id="admin-panel-users" role="tabpanel" aria-labelledby="admin-tab-users">
    {#if data.accountUsage}
      <UsagePanel report={data.accountUsage} />
    {:else}
      <p class="error" role="alert">Account usage is unavailable right now.</p>
    {/if}
  </div>
  {:else if activeTab === "sources"}
  <div id="admin-panel-sources" role="tabpanel" aria-labelledby="admin-tab-sources">
    <!-- td-eec7db: external sightings sources (Artsobservasjoner via Artskart). -->
    <SourcesPanel sources={data.sources} form={form?.kind === "sources" ? form : null} />
  </div>
  {:else if activeTab === "taxonomy"}
  <div id="admin-panel-taxonomy" role="tabpanel" aria-labelledby="admin-tab-taxonomy">
    <!-- td-6093ae: the yearly eBird taxonomy refresh. -->
    <TaxonomyPanel data={data.taxonomyRefresh} form={form?.kind === "taxonomy" ? form : null} />
  </div>
  {:else if activeTab === "metrics"}
  <div id="admin-panel-metrics" role="tabpanel" aria-labelledby="admin-tab-metrics">
    <!-- td-009031 / td-67b481: trends over days, read when the tab opens. -->
    <StuckPagesPanel />
    <ServerFreezesPanel />
    <SlowPagesPanel />
    <EbirdTrafficPanel />
  </div>
  {:else}
  <div id="admin-panel-health" role="tabpanel" aria-labelledby="admin-tab-health">
  <!-- td-a47c0d: live system cards, refreshed every 30 s while this tab is open. -->
  <SystemHealthPanel />
  <section class="card health" aria-labelledby="health-heading">
    <h2 id="health-heading">Memory</h2>
    {#if !data.health}
      <p class="error" role="alert">Memory data is unavailable right now.</p>
    {:else}
      {@const h = data.health}
      {@const previousWebRun = h.runs.find((r) => r.process === "web" && !isCurrentRun(r))}
      <p class="muted">
        PM2 restarts the web app above {h.limits.web.toLocaleString()} MB and the worker above
        {h.limits.worker} MB of total memory. JavaScript data is capped at {h.web.heapLimitMb} MB; the
        rest of total memory is mostly space kept by the allocator after large database results.
        Refresh the page for current numbers.
      </p>
      <h3>Web app (now)</h3>
      <div class="stat-grid">
        <div class="stat-tile"><span class="stat-label">Total memory</span><span class="stat-value">{h.web.rssMb} MB</span><span class="muted">of {h.limits.web.toLocaleString()} MB limit</span></div>
        <div class="stat-tile"><span class="stat-label">JavaScript data</span><span class="stat-value">{h.web.heapUsedMb} MB</span><span class="muted">{h.web.heapTotalMb} MB reserved · cap {h.web.heapLimitMb} MB</span></div>
        <div class="stat-tile"><span class="stat-label">Other native</span><span class="stat-value">{h.web.externalMb} MB</span><span class="muted">buffers outside the heap</span></div>
        <div class="stat-tile"><span class="stat-label">Up for</span><span class="stat-value">{fmtUptime(h.web.uptimeSeconds)}</span><span class="muted">since {fmtWhen(h.web.startedAt)} · pid {h.web.pid}</span></div>
        <div class="stat-tile"><span class="stat-label">Previous web run</span>{#if previousWebRun}<span class="stat-value">{previousWebRun.peakRssMb} MB peak</span><span class="muted">Ended: {runEnd(previousWebRun).toLowerCase()} · last sample {fmtWhen(previousWebRun.lastSampleAt)}</span>{:else}<span class="stat-value">Not recorded</span><span class="muted">History begins with this run</span>{/if}</div>
      </div>
      <h3>Worker (latest sample)</h3>
      {#if h.worker}
        <p>{h.worker.rssMb} MB total · {h.worker.heapUsedMb} MB JavaScript data · of {h.limits.worker} MB limit · sampled {fmtWhen(h.worker.at)} · run started {fmtWhen(h.worker.startedAt)}{h.worker.endReason === "graceful shutdown" ? " · cleanly shut down" : liveWorker.alive && liveWorker.pid === h.worker.pid ? " · running" : " · end unknown"}</p>
      {:else}
        <p class="muted">No worker samples yet. The worker records one when it starts and every {h.sampleIntervalMinutes} minutes.</p>
      {/if}
      {#each ["web", "worker"] as const as proc (proc)}
        {@const c = healthChart(proc)}
        <h3>{proc === "web" ? "Web app" : "Worker"}: last {h.retentionDays} days</h3>
        {#if c && c.count > 1}
          <svg class="memchart" viewBox="0 0 {CHART_W} {CHART_H}" preserveAspectRatio="none" role="img"
            aria-label={`${proc === "web" ? "Web app" : "Worker"} total memory over ${h.retentionDays} days, peak ${c.peak} MB, restart limit ${c.limit} MB`}>
            <line class="limit" x1="0" x2={CHART_W} y1={c.limitY} y2={c.limitY} />
            <polyline class="heap" points={c.heap} />
            <polyline class="rss" points={c.rss} />
          </svg>
          <p class="muted chart-key"><span class="key rss">Total memory</span> · <span class="key heap">JavaScript data</span> · <span class="key limit">restart limit {c.limit} MB</span> · peak {c.peak} MB</p>
        {:else}
          <p class="muted">Not enough samples yet (one every {h.sampleIntervalMinutes} minutes).</p>
        {/if}
      {/each}
      <h3>Tags</h3>
      {#if data.tagHealth}
        {@const tr = data.tagHealth.runs[0]}
        <p>
          {#if tr}
            Last consistency check {fmtWhen(tr.startedAt)}:
            <span class="badge" data-color={tr.status === "failed" ? "error" : tr.status === "fixed" && !tr.bootstrap ? "warn" : "ok"}>{tr.status === "failed" ? "Failed" : tr.status === "fixed" ? (tr.bootstrap ? "Initial build" : "Fixed problems") : tr.status === "deferred" ? "Waited for repair" : "Clean"}</span>
            · {Object.values(tr.fixed).reduce((a, b) => a + b, 0).toLocaleString()} fixed
          {:else}
            No consistency check has run yet.
          {/if}
          · <span class="badge" data-color={data.tagHealth.unclearedCount > 0 ? "error" : "ok"}>{data.tagHealth.unclearedCount} unresolved write failure{data.tagHealth.unclearedCount === 1 ? "" : "s"}</span>
          {#if data.tagHealth.repair?.pending}· <span class="badge" data-color="warn">Repair pending</span>{/if}
        </p>
      {:else}
        <p class="muted">Tag data is unavailable right now.</p>
      {/if}
      <h3>Runs in the last {h.retentionDays} days</h3>
      <p class="muted">A new run means the process started again after a deploy or restart. Only a clean worker drain has a known end; crashes and forced restarts stay “Unknown” because the app cannot prove their cause.</p>
      {#if h.runs.length === 0}
        <p class="muted">No samples recorded yet.</p>
      {:else}
        <div class="table-scroll">
          <table class="runs">
            <thead><tr><th scope="col">Process</th><th scope="col">Started</th><th scope="col">Last sample</th><th scope="col">Peak</th><th scope="col">Last</th><th scope="col">Ended</th></tr></thead>
            <tbody>
              {#each h.runs as r (`${r.process}-${r.pid}-${r.startedAt}`)}
                <tr class:nearlimit={r.peakRssMb >= h.limits[r.process] * 0.85}>
                  <td>{r.process === "web" ? "Web app" : "Worker"}</td>
                  <td>{fmtWhen(r.startedAt)}</td>
                  <td>{fmtWhen(r.lastSampleAt)}</td>
                  <td>{r.peakRssMb} MB</td>
                  <td>{r.lastRssMb} MB</td>
                  <td>{runEnd(r)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {/if}
  </section>
  </div>
  {/if}
</div>

{#if modelModal}
  {@const curr = modelEntry(data.ai.current[modelModal.surface])}
  {@const next = modelEntry(modelModal.model)}
  <!-- Reuses the house modal pattern (trips/[id]/+page.svelte) rather than a
       second dialog implementation (AGY correction 6). -->
  <div class="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="model-modal-title">
    <div class="modal">
      <h3 id="model-modal-title">Change {surfaceTitle(modelModal.surface)} model?</h3>
      <div class="diff-box">
        <div class="diff-col">
          <span class="diff-label">Current</span>
          <strong>{curr?.label ?? data.ai.current[modelModal.surface]}</strong>
          <span class="muted">{curr ? fmtRatePair(curr) : "Rate unavailable"}</span>
        </div>
        <span class="diff-arrow">→</span>
        <div class="diff-col">
          <span class="diff-label">New</span>
          <strong>{next?.label ?? modelModal.model}</strong>
          <span class="muted">{next ? fmtRatePair(next) : "Rate unavailable"}</span>
        </div>
      </div>
      <p class="multiplier">{costMultiplierText(curr, next)}</p>
      <p class="scope-note">Applies to future calls only — nothing is regenerated.</p>
      <div class="actions">
        <button type="button" class="btn" onclick={() => (modelModal = null)}>Cancel</button>
        <form
          method="POST"
          action="?/set_ai_model"
          use:enhance={() => {
            setModelBusy = true;
            return async ({ result, update }) => {
              await update();
              setModelBusy = false;
              if (result.type === "success") modelModal = null;
            };
          }}
        >
          <input type="hidden" name="surface" value={modelModal.surface} />
          <input type="hidden" name="model" value={modelModal.model} />
          <button type="submit" class="btn accent-solid" disabled={setModelBusy}>
            {setModelBusy ? "Saving…" : "Confirm"}
          </button>
        </form>
      </div>
    </div>
  </div>
{/if}

<style>
  .family-issue label { display: flex; align-items: center; gap: 0.75rem; min-height: 48px; font-size: 1rem; cursor: pointer; }
  .family-issue input { width: 24px; height: 24px; }
  .family-enrichment { padding: 1rem; margin-block: 1rem; background:var(--card); border:1px solid var(--border); border-radius:8px; }
  .family-enrichment h2 { font-size:1.1rem; margin:0 0 0.75rem; }
  .family-enrichment p { margin:0.7rem 0; line-height:1.5; }
  .family-enrichment button { min-height:48px; padding:10px 16px; font-size:1rem; font-weight:600; border:1px solid var(--accent); border-radius:8px; background:var(--accent); color:var(--on-accent); cursor:pointer; }
  .family-enrichment button.secondary { background:var(--card); color:var(--accent); }
  .family-enrichment summary { min-height:48px; padding-block:12px; cursor:pointer; }
  .family-enrichment form { display:flex; flex-wrap:wrap; gap:0.75rem; }
  .nudge-model { display:grid; gap:4px; width:100%; max-width:420px; }
  .nudge-model select { width:100%; }
  .approval { width:100%; border:2px solid var(--accent); border-radius:8px; padding:16px; margin-top:12px; }
  .approval h3 { margin-top:0; }

  .page {
    max-width: 960px;
    margin: 0 auto;
    padding: 16px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  .refresh-controls {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    flex-wrap: wrap;
  }
  h1 {
    font-size: 1.35rem;
    margin: 0;
  }
  .tablewrap {
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.88rem;
  }
  th {
    text-align: left;
    color: var(--muted);
    font-weight: 600;
    font-size: 0.8rem;
    padding: 6px 10px 6px 0;
  }
  td {
    padding: 6px 10px 6px 0;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  tr:last-child td {
    border-bottom: none;
  }
  .badge {
    display: inline-block;
    font-size: 0.75rem;
    font-weight: 700;
    border-radius: 6px;
    padding: 2px 8px;
    background: var(--bg);
    color: var(--muted);
  }
  .badge[data-color="ok"],
  .badge[data-color="busy"] {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .badge[data-color="warn"] {
    background: var(--need-bg);
    color: var(--need-text);
  }
  .badge[data-color="error"] {
    background: var(--danger-soft);
    color: var(--danger);
  }
  .jobs {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .jobs li {
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
  }
  .jobs li:last-child {
    border-bottom: none;
  }
  .jobhead {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: baseline;
  }
  .jobmeta {
    font-size: 0.82rem;
    margin-top: 2px;
  }
  .nudge {
    display: flex;
    gap: 12px;
    align-items: center;
    flex-wrap: wrap;
    margin: 12px 0 4px;
  }
  .worker-control {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 14px;
  }
  .worker-control button {
    min-height: 48px;
    padding: 9px 16px;
    border: 1px solid var(--danger);
    border-radius: 8px;
    background: var(--card);
    color: var(--danger);
    font-weight: 700;
    cursor: pointer;
  }
  .worker-control button.resume {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .worker-control button:disabled {
    border-color: var(--border);
    color: var(--muted);
    cursor: not-allowed;
  }
  .nudge button {
    min-height: 48px;
    padding: 10px 18px;
    border-radius: 8px;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
  }
  .nudge button:disabled {
    opacity: 0.5;
  }
  .ok {
    color: var(--seen-text);
    margin: 6px 0;
  }
  .muted {
    color: var(--muted);
    font-size: 0.85rem;
  }
  .mono {
    font-family: ui-monospace, monospace;
    font-size: 0.78rem;
    word-break: break-all;
    margin: 4px 0 0;
  }
  .code {
    display: block;
    color: var(--muted);
    font-size: 0.75rem;
  }
  .errcell {
    color: var(--danger);
    font-size: 0.82rem;
    max-width: 320px;
  }
  .nowrap {
    white-space: nowrap;
  }
  .error {
    color: var(--danger);
    font-weight: 600;
    margin: 8px 0;
  }
  .linkish {
    background: none;
    border: none;
    color: var(--accent);
    cursor: pointer;
    font-size: 0.85rem;
    padding: 4px 8px;
    min-height: 48px;
  }
  .linkish:hover {
    text-decoration: underline;
  }
  button.secondary {
    min-height: 48px;
    padding: 8px 16px;
    border-radius: 8px;
    background: var(--card);
    color: var(--accent);
    border: 1px solid var(--accent);
    cursor: pointer;
  }
  button.secondary:disabled {
    cursor: wait;
    opacity: 0.65;
  }
  details summary {
    cursor: pointer;
    min-height: 48px;
    display: flex;
    align-items: center;
    color: var(--muted);
  }

  /* Tab bar (house .seg pattern, life/+page.svelte) */
  .seg {
    display: flex;
    gap: 0;
    margin-bottom: 14px;
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
    width: fit-content;
  }
  .seg button {
    border: 0;
    background: var(--card);
    padding: 0.4rem 1.1rem;
    font-size: 0.95rem;
    cursor: pointer;
    min-height: 48px;
    color: var(--text);
  }
  .seg button.active {
    background: var(--accent);
    color: var(--on-accent);
  }
  .seg { flex-wrap: wrap; max-width: 100%; }

  /* Server health (td-7739c2) */
  .health h3 { margin: 18px 0 6px; font-size: 1rem; }
  /* Health tiles: label, value and caption on their own lines, matching the
     AI & Cost tiles (GROK: inline spans ran together, "Total memory307 MBof…"). */
  .health .stat-tile > span { display: block; }
  .health .stat-value { font-size: 1.4rem; font-weight: 700; margin: 4px 0 2px; }
  .health .stat-tile > .muted { font-size: 0.78rem; }
  .memchart { display: block; width: 100%; height: 160px; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; }
  .memchart polyline { fill: none; stroke-width: 2; vector-effect: non-scaling-stroke; }
  .memchart polyline.rss { stroke: var(--accent); }
  .memchart polyline.heap { stroke: var(--muted); stroke-dasharray: 2 3; }
  .memchart line.limit { stroke: var(--danger); stroke-width: 1.5; stroke-dasharray: 6 4; vector-effect: non-scaling-stroke; }
  .chart-key .key { font-weight: 600; }
  .chart-key .key.rss { color: var(--accent); }
  .chart-key .key.limit { color: var(--danger); }
  .table-scroll { overflow-x: auto; }
  .runs { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
  .runs th, .runs td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); white-space: nowrap; }
  .runs tr.nearlimit td { color: var(--danger); font-weight: 600; }

  /* Usage meter */
  .stat-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 12px;
    margin-top: 10px;
  }
  .stat-tile {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px;
  }
  .stat-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
  }
  .stat-label {
    font-size: 0.82rem;
    color: var(--muted);
    font-weight: 600;
  }
  .stat-dollar {
    font-size: 1.6rem;
    font-weight: 700;
    margin: 4px 0 2px;
  }
  .stat-sub {
    font-size: 0.78rem;
  }

  /* Model choice */
  .surface-section {
    margin-top: 14px;
  }
  .surface-section h3 {
    font-size: 0.95rem;
    margin-bottom: 8px;
  }
  .model-options {
    display: grid;
    grid-template-columns: 1fr;
    gap: 10px;
  }
  .model-option {
    text-align: left;
    min-height: 48px;
    border: 1px solid var(--border);
    background: var(--card);
    border-radius: 8px;
    padding: 10px 14px;
    cursor: pointer;
    color: var(--text);
  }
  .model-option.active {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .model-option-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .model-label {
    font-weight: 700;
  }
  .model-rate {
    font-size: 0.82rem;
    margin-top: 2px;
  }
  .model-desc {
    font-size: 0.82rem;
    margin-top: 2px;
  }

  /* Confirmation modal (house pattern, trips/[id]/+page.svelte) */
  .modal-overlay {
    position: fixed;
    inset: 0;
    z-index: 2000;
    background: rgba(33, 37, 41, 0.6);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .modal {
    background: var(--card);
    border-radius: 8px;
    padding: 24px;
    max-width: 460px;
    width: 100%;
  }
  .modal h3 {
    margin-bottom: 12px;
  }
  .diff-box {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;
    flex-wrap: wrap;
  }
  .diff-col {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .diff-label {
    font-size: 0.75rem;
    color: var(--muted);
    text-transform: uppercase;
    font-weight: 700;
  }
  .diff-arrow {
    font-size: 1.2rem;
    color: var(--muted);
  }
  .multiplier {
    font-weight: 600;
    margin-bottom: 8px;
  }
  .scope-note {
    color: var(--muted);
    font-size: 0.85rem;
    margin-bottom: 20px;
  }
  .modal .actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .btn {
    min-height: 48px;
    padding: 10px 20px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    font-weight: 600;
  }
  .btn.accent-solid {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  .btn:disabled {
    opacity: 0.6;
    cursor: wait;
  }

  /* Compare Lab */
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 10px;
    font-size: 0.85rem;
    font-weight: 600;
  }
  .field input {
    min-height: 48px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-weight: 400;
  }
  .quickpills {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 10px;
  }
  .pill {
    border: 1px solid var(--border);
    background: var(--card);
    border-radius: 999px;
    padding: 0.25rem 0.9rem;
    font-size: 0.85rem;
    cursor: pointer;
    min-height: 48px;
  }
  .pill.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .model-checks {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 12px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 48px;
    font-size: 0.88rem;
  }

  .compare-result-title {
    margin: 16px 0 8px;
    font-size: 0.95rem;
  }
  .compare-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 12px;
  }
  .compare-col {
    border: 1px solid var(--border);
    background: var(--bg);
    border-radius: 8px;
    padding: 12px;
  }
  .compare-col.iserror {
    /* AGY correction 1: border-only signal on --bg, no hardcoded tint. */
    border-color: var(--danger);
  }
  .compare-col-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
  }
  .compare-metrics {
    margin-bottom: 8px;
  }
  .metric-dollar {
    font-size: 1.25rem;
    font-weight: 700;
  }
  .compare-section {
    margin-top: 8px;
    font-size: 0.85rem;
  }
  .compare-section h4 {
    font-size: 0.8rem;
    color: var(--muted);
    margin-bottom: 4px;
  }
  .compare-section ul {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .compare-section li {
    padding: 2px 0;
  }
  .abort-caption {
    /* AGY correction 5: always a visible caption, never hover-only. */
    color: var(--danger);
    font-size: 0.8rem;
    margin-top: 4px;
  }

  /* Recent calls */
  .chipsrow {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }

  @media (min-width: 640px) {
    .stat-grid {
      grid-template-columns: repeat(4, 1fr);
    }
    .compare-grid {
      /* AGY correction 4: 2 cols at 640, not repeat(var(--cols)) from 640. */
      grid-template-columns: repeat(2, 1fr);
    }
  }
  @media (min-width: 1024px) {
    .compare-grid {
      grid-template-columns: repeat(4, 1fr);
    }
  }
</style>
