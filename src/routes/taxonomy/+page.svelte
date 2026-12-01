<script lang="ts">
  import FieldGuideTabs from '$components/FieldGuideTabs.svelte';
  import ViewedBadge from '$components/ViewedBadge.svelte';
  import { familyDisplayName, taxonomyHref, taxonomyOrderId, taxonomySpeciesId, type TaxonomySort } from '$lib/taxonomy';
  import { page } from '$app/state';
  import { afterNavigate } from '$app/navigation';
  import { browser } from '$app/environment';
  import { tick } from 'svelte';
  import PathNavigation from '$components/PathNavigation.svelte';
  import { navigationAction, shouldRestoreNavigationOrigin } from '$lib/navigation-context.svelte';
  import { withReturnTo } from '$lib/navigation-context';
  import type { PageData } from './$types';
  let {data}:{data:PageData}=$props();
  const note=$derived(data.enrichment.note);
  const described=$derived(data.enrichment.ready);
  /** Orders with more families than this get a type-to-filter box (Passeriformes has 144). */
  const FAMILY_FILTER_MIN=12;
  let familyFilter=$state('');
  let filterOrder=$state('');
  // A newly opened order starts unfiltered.
  $effect(()=>{ if(data.order!==filterOrder){ filterOrder=data.order; familyFilter=''; } });
  /** Families with more species than this get a type-to-filter box (Tyrant Flycatchers has 442). */
  const SPECIES_FILTER_MIN=30;
  let speciesFilter=$state('');
  let filterFamily=$state('');
  // A newly opened family starts unfiltered.
  $effect(()=>{ if(data.family!==filterFamily){ filterFamily=data.family; speciesFilter=''; } });
  const rowsShown=$derived.by(()=>{
    const needle=speciesFilter.trim().toLowerCase();
    if(!needle)return data.rows;
    return data.rows.filter((r)=>r.name.toLowerCase().includes(needle) || r.scientificName.toLowerCase().includes(needle));
  });
  /** PathNavigation's immediate back link, repeated where the reader lands when they came from another page. */
  let backLink=$state<{href:string;label:string;onclick:(event:MouseEvent)=>void}|null>(null);
  const nearBackAt=$derived(!backLink ? null
    : data.focus && data.rows.some((r)=>r.code===data.focus) ? 'species'
    : data.family ? 'family'
    : data.order ? 'order'
    : null);
  function href(family?:string,order?:string,sort:TaxonomySort=data.sort,focus?:string) {
    const url=new URL(taxonomyHref(family,focus,order,sort),'https://birds.invalid');
    if(data.q)url.searchParams.set('q',data.q);
    return url.pathname+url.search+url.hash;
  }
  /** Closing an order keeps its row as the landing point. */
  function closeOrderHref(order:string) { return href()+'#'+taxonomyOrderId(order); }
  /**
   * The current view in a sort: the same URL with only `sort` changed, landing
   * back at the sort control (without JavaScript too) rather than at the
   * selection the reader has scrolled away from.
   */
  function sortHref(sort:TaxonomySort) {
    const url=new URL(page.url.href);
    if(sort==='taxonomic')url.searchParams.set('sort',sort); else url.searchParams.delete('sort');
    url.hash=SORT_ID;
    return url.pathname+url.search+url.hash;
  }
  const SORT_ID='taxonomy-sort';
  /** The selected sort is inert; without JavaScript it reloads to the control. */
  function stayOnCurrent(sort:TaxonomySort) {
    return (e:MouseEvent)=>{
      // Only a plain primary click; modified clicks keep their new-tab/window meaning.
      if(sort===data.sort && e.button===0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) e.preventDefault();
    };
  }
  function familiesShown<F extends {name:string|null;scientificName:string|null;code:string}>(families:F[]) {
    const needle=familyFilter.trim().toLowerCase();
    if(!needle)return families;
    return families.filter((f)=>[familyDisplayName(f),f.scientificName??''].some((v)=>v.toLowerCase().includes(needle)));
  }
  function detailHref(code:string) {
    const p=new URL(page.url.pathname+page.url.search+page.url.hash,'https://birds.invalid');
    p.searchParams.set('focus',code);
    p.hash=taxonomySpeciesId(code);
    return withReturnTo(`/species/${encodeURIComponent(code)}`,p.pathname+p.search+p.hash,undefined,'Taxonomy');
  }
  function speciesAction(code:string, label:string) { return navigationAction(data.user?.id,{label,originId:`taxonomy-species-${encodeURIComponent(code)}`,ui:{expanded:true}}); }
  /**
   * Where this view lands (td-f28538). A fragment in the URL wins: the link
   * chose it (the sort control, a species, a family, an order). Otherwise the
   * most specific selection: the linked species, else the open family's
   * description, else the open order. A linked species missing from the family
   * lands on the explanation, which carries the species' id.
   */
  function selectionTarget():HTMLElement|null {
    const hash=page.url.hash.slice(1);
    if(hash){
      let decoded=hash;
      try { decoded=decodeURIComponent(hash); } catch { /* keep the raw fragment */ }
      const named=document.getElementById(hash) ?? document.getElementById(decoded);
      if(named)return named;
    }
    return data.focus ? document.getElementById(taxonomySpeciesId(data.focus))
      : data.family ? document.getElementById('family-title')
      : data.order ? document.getElementById(taxonomyOrderId(data.order))
      : null;
  }
  /** The control keyboard focus moves to for a landing point. */
  function focusableFor(target:HTMLElement):HTMLElement|null {
    // Each landing point's own control, never the repeated Back link that may sit beside it.
    if(target.classList.contains('order'))return target.querySelector<HTMLElement>(':scope > a.disclosure');
    if(target.matches('.species li'))return target.querySelector<HTMLElement>('.name > a');
    return target.closest('summary')
      ?? (target.matches('a[href],[tabindex]') ? target : null)
      ?? target.querySelector<HTMLElement>('a[aria-current]')
      ?? target.querySelector<HTMLElement>('a[href]');
  }
  /** Bring the landing point into view and give it keyboard focus; folded sections holding it open first. */
  function placeSelection() {
    const target=selectionTarget();
    if(!target)return;
    for(let d=target.closest('details');d;d=d.parentElement?.closest('details') ?? null) d.open=true;
    focusableFor(target)?.focus({preventScroll:true});
    target.scrollIntoView({block:target.matches('.species li, .focus-missing')?'center':'start'});
  }
  // Arriving on a new trail entry (a link from a species page, a fresh load).
  // A restored origin is PathNavigation's to place, and Back/Forward keeps the
  // position the browser restores.
  function restoreTaxonomy({ originId }: { originId: string | null }) {
    if (originId) return;
    requestAnimationFrame(()=>{ if(shouldRestoreNavigationOrigin()) placeSelection(); });
  }
  /** Only the sort changed: the reader stays at the sort control. */
  function sortOnly(from:URL,to:URL) {
    const strip=(u:URL)=>{ const p=new URLSearchParams(u.search); p.delete('sort'); p.sort(); return p.toString(); };
    return from.searchParams.get('sort')!==to.searchParams.get('sort') && strip(from)===strip(to);
  }
  // In-page order, family, breadcrumb and sort links keep the same trail entry,
  // so PathNavigation does not restore; they carry data-sveltekit-noscroll and
  // land here instead of at the top of the page.
  afterNavigate(({from,to,type})=>{
    if(type==='popstate'||type==='enter'||!from||!to||from.url.pathname!==to.url.pathname)return;
    if(sortOnly(from.url,to.url))return;
    // Closing an order (nothing selected) leaves the reader where they clicked.
    if(!data.family && !data.order && !data.focus)return;
    void tick().then(()=>requestAnimationFrame(placeSelection));
  });
</script>
<svelte:head><title>Taxonomy — birds</title></svelte:head>
{#snippet nearBack()}{#if backLink}<p class="near-back"><a href={backLink.href} onclick={backLink.onclick}>← Back to {backLink.label}</a></p>{/if}{/snippet}
<div class="page">
  <PathNavigation accountId={data.user?.id} label="Taxonomy" href={page.url.pathname + page.url.search + page.url.hash} fallbackHref="/species" fallbackLabel="Field guide" hideWhenNoPath onRestore={restoreTaxonomy} bind:backLink />
  <h1>📖 Field guide</h1>
  <p class="muted">Explore how birds are related, then follow a species to study it.</p>
  <FieldGuideTabs active="taxonomy" />
  <details class="card intro">
    <summary><h2>Understanding bird taxonomy</h2></summary>
    <p>Taxonomy names and groups birds by their relationships. This guide follows the eBird taxonomy, so its species names agree with the rest of Birds.</p>
    <details class="topic"><summary>Orders, families, genera, and species</summary>
      <dl><dt>Order</dt><dd>A broad group containing related families, such as Accipitriformes, which includes several families of birds of prey.</dd>
      <dt>Family</dt><dd>A closer grouping of relatives. Pandionidae is the Osprey family. Scientific family names usually end in “-idae.”</dd>
      <dt>Genus</dt><dd>A grouping within a family. The first part of a scientific species name identifies its genus: <em>Pandion</em> in <em>Pandion haliaetus</em>.</dd>
      <dt>Species</dt><dd>The level used for the species lists in this app. A two-part scientific name identifies a species; common names are the familiar names used in a language.</dd></dl>
      <p>Taxonomic order places relatives together; it is not alphabetical order or a ranking of importance. This browser steps through orders, families, and species. Genus is explained here but is not a separate browsing level.</p>
    </details>
    <details class="topic"><summary>Why names and classifications change</summary><p>New evidence can lead specialists to rearrange relationships, split one species into several, or combine species. Refreshing reference information does not automatically resolve which newly defined species an old observation represents.</p><p><a href="https://www.birds.cornell.edu/clementschecklist/introduction/updateindex/october-2025/" target="_blank" rel="noopener">Cornell: taxonomy changes and taxon concepts</a></p></details>
    <details class="topic"><summary>Subspecies, hybrids, and uncertain identifications</summary><p>A species can contain subspecies and identifiable groups. eBird also accepts hybrid reports and uncertain identifications: a “slash” identifies alternatives, while a “spuh” reports a broader identification, such as an unidentified bird in a group. These reports are not additional species in this browser.</p><p>This reference does not convert these reports into confirmed sightings or change your life list.</p><a href="https://www.birds.cornell.edu/clementschecklist/about/methods/" target="_blank" rel="noopener">Cornell: classification methods</a></details>
  </details>
  <details class="card" open>
    <summary><h2>Browse taxonomy</h2></summary>
    <form action="/taxonomy" method="GET" data-sveltekit-noscroll><label for="taxonomy-search">Search orders, families, or species</label>{#if data.sort==='taxonomic'}<input type="hidden" name="sort" value="taxonomic" />{/if}<div class="search"><input id="taxonomy-search" name="q" type="search" value={data.q} placeholder="Name or banding code" /><button>Search</button>{#if data.q}<a href={taxonomyHref(undefined,undefined,undefined,data.sort)}>Clear</a>{/if}</div></form>
    <div class="sort-row" id={SORT_ID}><span id="taxonomy-sort-label">Sort</span><span class="sort-toggle" role="group" aria-labelledby="taxonomy-sort-label">
      <a href={sortHref('name')} aria-current={data.sort==='name'?'true':undefined} onclick={stayOnCurrent('name')} data-sveltekit-noscroll data-sveltekit-keepfocus>Alphabetical</a>
      {#if data.summary.ordered}<a href={sortHref('taxonomic')} aria-current={data.sort==='taxonomic'?'true':undefined} onclick={stayOnCurrent('taxonomic')} data-sveltekit-noscroll data-sveltekit-keepfocus>Taxonomic order</a>{:else}<span class="unavailable" aria-disabled="true">Taxonomic order</span>{/if}
    </span></div>
    <p class="muted">{data.sort==='taxonomic' ? 'Taxonomic order places related orders, families, and species next to each other, as on eBird checklists.' : 'Orders, families, and species are listed A–Z by name.'}</p>
    <p class="muted">{data.summary.total} current species. Counts include only species, not other reporting categories. Family notes: {described} of {data.summary.families.length} families.{#if data.summary.refreshed} Taxonomy refreshed {new Date(data.summary.refreshed).toLocaleDateString()}.{/if}</p>
    {#if !data.summary.ordered}<p role="status">Classification and taxonomic ordering await a taxonomy refresh. Species remain available below and in Browse species.</p>{/if}
    {#if data.viewedUnavailable}<p role="status">Your viewing history is temporarily unavailable.</p>{/if}
    {#if data.unavailableOrder}<p role="status">This order is no longer available in the loaded taxonomy. <a href={taxonomyHref(undefined,undefined,undefined,data.sort)}>Return to the overview</a>.</p>{/if}
    {#if data.unavailableFamily}<p role="status">This family is no longer available in the loaded taxonomy. <a href={taxonomyHref(undefined,undefined,undefined,data.sort)}>Return to the overview</a>.</p>{/if}
    {#if !data.groups.length && !data.missingMatches}<p>No matching orders, families, or species.</p>{/if}
    {#each data.groups as group (group.name)}
      {@const expanded=data.order===group.name || (group.name==='Classification unavailable' && !!data.selected && !data.selected.order)}
      {@const shown=expanded ? familiesShown(group.families) : []}
      <div class="order" id={taxonomyOrderId(group.name)}>{#if nearBackAt==='order' && data.order===group.name}{@render nearBack()}{/if}<a class="disclosure" aria-expanded={expanded} href={expanded ? closeOrderHref(group.name) : href(undefined,group.name)} data-sveltekit-noscroll data-sveltekit-keepfocus><span aria-hidden="true">{expanded?'▾':'▸'}</span><strong>{group.name}</strong><span class="muted">{group.families.length} {group.families.length===1?'family':'families'} · {group.count} species{data.q ? ` · ${group.matching} matching` : ''}</span></a>
        {#if expanded}
          {#if browser && group.families.length>FAMILY_FILTER_MIN}<!-- client-only: the filter needs JavaScript -->
            <div class="family-filter"><label for="family-filter">Filter families in {group.name}</label><input id="family-filter" type="search" bind:value={familyFilter} placeholder="Family name" autocomplete="off" />
              {#if familyFilter.trim()}<p class="filter-active"><span role="status">Filtered by “{familyFilter.trim()}”: {shown.length ? `showing ${shown.length} of ${group.families.length} families.` : `no families match.`}</span> <button type="button" class="clear-filter" onclick={()=>{ familyFilter=''; document.getElementById('family-filter')?.focus(); }}>Clear filter</button></p>
              {:else}<p class="muted" role="status">{group.families.length} families.</p>{/if}</div>
          {/if}
          <ul class="families">{#each shown as family (family.code)}<li><a class="disclosure" aria-expanded={data.family===family.code} href={data.family===family.code ? href(undefined,group.name) : href(family.code,group.name)} data-sveltekit-noscroll data-sveltekit-keepfocus><span aria-hidden="true">{data.family===family.code?'▾':'▸'}</span><strong>{familyDisplayName(family)}</strong>{#if family.scientificName}<em>{family.scientificName}</em>{/if}<span class="muted">{family.count} species{data.q ? ` · ${family.matching} matching` : ''}</span></a></li>{/each}</ul>
        {/if}
      </div>
    {/each}
    {#if data.missingMatches}<a class="disclosure" href={href('unclassified')} data-sveltekit-noscroll data-sveltekit-keepfocus>Classification unavailable · {data.missingMatches} species</a>{/if}
  </details>
  {#if data.family && !data.unavailableFamily}
    {#key data.family}
    {@const familyName=data.selected ? familyDisplayName(data.selected) : 'Classification unavailable'}
    <details class="card" open>
      <summary><h2 id="family-title">{familyName}</h2></summary>
      {#if nearBackAt==='family'}{@render nearBack()}{/if}
      <p class="crumbs">{#if data.selected?.order}<a href={href(undefined,data.selected.order)} data-sveltekit-noscroll data-sveltekit-keepfocus>{data.selected.order}</a> <span aria-hidden="true">›</span> {/if}<span>{familyName}</span>{#if data.selected?.scientificName} <em>{data.selected.scientificName}</em>{/if}</p>
      {#if note?.content && note.source}
        {#each note.content.paragraphs as paragraph}
          <h3>{paragraph.topic}</h3><p>{paragraph.text}</p>
        {/each}
        <p class="muted">AI summary, automatically checked against the source; not human-reviewed.
          {#each note.sources as source}
            Adapted from <a href={source.url} target="_blank" rel="noopener">{source.attribution}: {source.title}</a>,
            <a href={source.licenseUrl} target="_blank" rel="noopener">{source.license}</a>.
          {/each}
          Generated {note.generatedAt ? new Date(note.generatedAt).toLocaleDateString() : ''}.
        </p>
        {#if note.stale}<p class="muted">Showing the previous description while an updated version is pending.</p>{/if}
      {:else if note?.status === 'no_source'}
        <p class="muted">No suitable family source was found yet. The background process will check again; the species list remains available below.</p>
      {:else if note?.status === 'error'}
        <p class="muted">This description could not be completed yet. An automatic retry is scheduled.</p>
      {:else}
        <p class="muted">This family description is awaiting automatic enrichment{data.enrichment.paused ? ' (currently paused)' : ''}. The species list is available below.</p>
      {/if}
      {#if data.selected}<a class="family-browse" href={'/species?family='+encodeURIComponent(data.selected.code)}>Browse this family with Field Guide filters →</a>{/if}
    </details>
    <details class="card" open>
      <summary><h2>Species in {familyName} <span class="count">({data.rows.length})</span></h2></summary>
      <p>{data.rows.length} species{data.q ? ' matching your search' : ''}. {data.sort==='taxonomic' ? 'Listed in taxonomic order where available.' : 'Listed A–Z by common name.'}</p>
      {#if data.focusUnavailable}<p role="status" id={taxonomySpeciesId(data.focus)} class="focus-missing" tabindex="-1">The linked species is not in this family’s current results. <a href={taxonomyHref(data.family,undefined,undefined,data.sort)}>Show this family without search filters</a>.</p>{/if}
      {#if browser && data.rows.length>SPECIES_FILTER_MIN}<!-- client-only: the filter needs JavaScript -->
        <div class="species-filter"><label for="species-filter">Filter species in {familyName}</label><input id="species-filter" type="search" bind:value={speciesFilter} placeholder="Common or scientific name" autocomplete="off" />
          {#if speciesFilter.trim()}<p class="filter-active"><span role="status">Filtered by “{speciesFilter.trim()}”: {rowsShown.length ? `showing ${rowsShown.length} of ${data.rows.length} species.` : 'no species match.'}</span> <button type="button" class="clear-filter" onclick={()=>{ speciesFilter=''; document.getElementById('species-filter')?.focus(); }}>Clear filter</button></p>{/if}</div>
      {/if}
      <ul class="species">{#each rowsShown as row (row.code)}<li id={taxonomySpeciesId(row.code)} class:focused={data.focus===row.code}>{#if data.focus===row.code}{#if nearBackAt==='species'}{@render nearBack()}{/if}<strong class="focus-label">Selected species</strong>{/if}<div class="name"><a id={`taxonomy-species-${encodeURIComponent(row.code)}`} class="path-focus-target" href={detailHref(row.code)} onclick={speciesAction(row.code,row.name)}>{row.name}</a>{#if data.viewed[row.code]}<ViewedBadge view={data.viewed[row.code]} />{/if}{#if row.extinct===true}<span>Extinct</span>{/if}</div><em>{row.scientificName}</em>{#if row.matchedBandingCode}<p class="muted">Banding code: {row.matchedBandingCode}</p>{/if}</li>{/each}</ul>
      {#if data.selected?.order && rowsShown.length>10}<p class="list-end"><a href={href(undefined,data.selected.order)} data-sveltekit-noscroll data-sveltekit-keepfocus>↑ Back to {data.selected.order} families</a></p>{/if}
    </details>
    {/key}
  {/if}
  <p class="muted"><a href="https://ebird.org" target="_blank" rel="noopener">Data from eBird.org</a>. Classification reference: <a href="https://www.birds.cornell.edu/clementschecklist/" target="_blank" rel="noopener">Cornell’s eBird/Clements checklist</a>.</p>
</div>
<style>
  #family-title, .order, .sort-row, .focus-missing { scroll-margin-top: 90px; }
  /* Section cards fold like Home's (td-f28538): the whole header is the 48px control. */
  .card > summary { display: flex; flex-wrap: nowrap; align-items: center; gap: 12px; min-height: 48px; padding: 0; list-style: none; }
  .card > summary::-webkit-details-marker { display: none; }
  .card > summary::after { content: "▾"; margin-left: auto; flex-shrink: 0; color: var(--muted); }
  .card:not([open]) > summary::after { content: "▸"; }
  .card > summary h2 { margin: 0; font-size: 1.05rem; }
  .card[open] > summary { margin-bottom: 12px; }
  .card.intro > p:first-of-type { margin-top: 0; }
  .count { color: var(--muted); font-weight: 400; }
  .sort-row { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin: 8px 0; font-weight: 600; }
  .sort-toggle { display: inline-flex; flex-wrap: wrap; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); padding: 2px; }
  .sort-toggle a, .sort-toggle .unavailable { min-height: 48px; display: inline-flex; align-items: center; padding: 0 14px; border-radius: 6px; color: var(--text); text-decoration: none; }
  .sort-toggle a[aria-current] { background: var(--accent); color: var(--on-accent); }
  .sort-toggle .unavailable { color: var(--muted); font-weight: 400; }
  @media (hover: hover) { .sort-toggle a:not([aria-current]):hover { text-decoration: underline; } }
  .family-filter { margin: 4px 0 8px 16px; }
  .species-filter { margin: 8px 0; }
  .species-filter label { display: block; font-weight: 600; margin-bottom: 6px; }
  .near-back { margin: 0 0 4px; }
  .near-back a, .list-end a { min-height: 48px; display: inline-flex; align-items: center; font-weight: 600; }
  .list-end { margin: 8px 0 0; }
  /* The open order and family stand out beyond the ▸/▾ arrow. */
  .disclosure[aria-expanded="true"] { background: var(--accent-soft); box-shadow: inset 4px 0 0 var(--accent); padding-left: 12px; padding-right: 8px; border-radius: 4px; }
  .family-filter label { display: block; font-weight: 600; margin-bottom: 6px; }
  .family-filter p { margin: 6px 0; }
  /* An active filter is easy to miss when you come back to the order (AGY4): say so plainly, with a way out. */
  .filter-active { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px 12px; border: 1px solid var(--info-border); border-radius: 6px; background: var(--info-bg); color: var(--info-text); font-weight: 600; }
  .clear-filter { min-height: 48px; }
  /* A long pasted term wraps inside the banner instead of widening the page. */
  .filter-active > span { flex: 1 1 12rem; min-width: 0; overflow-wrap: anywhere; }
  .crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
  .crumbs a { min-height: 48px; display: inline-flex; align-items: center; font-weight: 600; }
  .page{max-width:960px;margin:0 auto;padding:16px}h1{font-size:1.4rem;margin-bottom:8px}h2{font-size:1.15rem;margin-bottom:12px}.page>p{margin:12px 0}.card{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:16px;margin:16px 0}.card p{margin:12px 0}.muted{color:var(--muted);font-size:.9rem}summary,.disclosure,.family-browse{min-height:48px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 0}summary{display:list-item;cursor:pointer;font-weight:600}details,.order{border-top:1px solid var(--border)}dt{font-weight:700;margin-top:12px}dd{margin:4px 0 12px}.search{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin:8px 0}input{flex:1;min-width:0;width:100%;min-height:48px;font-size:1rem;background:var(--bg);color:var(--text);padding:10px;border:1px solid var(--border);border-radius:6px}button{min-height:48px;padding:10px 16px;font-size:1rem;background:var(--accent);color:var(--on-accent);border:0;border-radius:6px}.families{list-style:none;padding-left:16px}.disclosure{text-decoration:none}@media (hover:hover){.disclosure:hover{text-decoration:underline}}.species{list-style:none;padding:0}.species li{padding:12px 8px;border-top:1px solid var(--border);scroll-margin-top:90px;overflow-wrap:anywhere}.name{display:flex;align-items:center;flex-wrap:wrap;gap:12px}.name a{min-height:48px;display:inline-flex;align-items:center;font-weight:700}.focused{border:2px solid var(--accent);border-radius:6px}.focus-label{display:block;font-size:.85rem}.card a:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.search a{min-height:48px;display:inline-flex;align-items:center}
</style>
