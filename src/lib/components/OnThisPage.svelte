<script module lang="ts">
  import { tick } from "svelte";
  import { replaceState } from "$app/navigation";
  import { page } from "$app/state";
  import {
    openEnclosingDetails,
    sectionFocusTarget,
    sectionHref,
  } from "$lib/section-navigation";

  export type OnPageSection = { id: string; label: string };

  /**
   * Jump to a section by id (td-aae2f6): open its fold (and any fold around
   * it), put the fragment in the address bar without a new history entry,
   * scroll to it and focus its heading. Exported so in-page pointers (the
   * "↓" links to other-source cards) take the same path.
   */
  export async function jumpToSection(id: string): Promise<void> {
    await tick();
    const target = document.getElementById(id);
    if (!target) return;
    openEnclosingDetails(target);
    // window.location, not page.url: /forecast/data keeps its live query in
    // the address bar through replaceState, which leaves page.url behind.
    // page.state carries the PathNavigation trail and the hub's own state.
    replaceState(sectionHref(location.pathname, location.search, id), page.state);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    sectionFocusTarget(target).focus({ preventScroll: true });
  }
</script>

<script lang="ts">
  /**
   * "On this page" for the Forecast tabs (td-aae2f6): one link per section,
   * the same strip the species page has. Every section is a folding card; a
   * link opens a folded one before it scrolls there. Arriving on a fragment
   * (a link from another page, or the job chip while already here) opens
   * the section it names too.
   */
  import { afterNavigate } from "$app/navigation";
  import { onMount } from "svelte";
  import { shouldEnhanceSectionLink } from "$lib/section-navigation";

  let { sections }: { sections: OnPageSection[] } = $props();

  function onLinkClick(event: MouseEvent, id: string) {
    if (!shouldEnhanceSectionLink(event)) return;
    event.preventDefault();
    void jumpToSection(id);
  }

  /** A fragment that names a section inside a closed fold: open it and go there. */
  async function revealHash() {
    const id = decodeURIComponent(location.hash.slice(1));
    if (!id) return;
    await tick();
    const target = document.getElementById(id);
    if (target && openEnclosingDetails(target)) target.scrollIntoView({ block: "start" });
  }

  afterNavigate(() => void revealHash());
  onMount(() => {
    const onHash = () => void revealHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  });
</script>

{#if sections.length > 1}
  <nav class="on-page" aria-label="On this page">
    <span class="on-page-label">On this page</span>
    <div class="on-page-links">
      {#each sections as section (section.id)}
        <a href={`#${section.id}`} onclick={(event) => onLinkClick(event, section.id)}>{section.label}</a>
      {/each}
    </div>
  </nav>
{/if}

<style>
  .on-page {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin: 0 0 16px;
    padding: 6px 12px;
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
    gap: 0 14px;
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
</style>
