/**
 * td-aae2f6: every section on the three Forecast tabs folds, open by default,
 * and each tab has an "On this page" strip whose links open a folded section
 * before jumping to it. Source-level, like home-collapsible.test.ts.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const TABS = {
  area: "src/routes/forecast/+page.svelte",
  species: "src/routes/forecast/species/+page.svelte",
  data: "src/routes/forecast/data/+page.svelte",
};
const CARDS = [
  "src/lib/components/external/ExternalNearCard.svelte",
  "src/lib/components/external/ExternalSpeciesCard.svelte",
  "src/lib/components/external/ExternalSourcesCard.svelte",
];

/** Markup only: the page after its </script>, without the <style> block. */
function markup(page: string): string {
  const body = page.slice(page.lastIndexOf("</script>"));
  return body.slice(0, body.indexOf("<style"));
}

/** Every `<summary>…</summary>` of a folding card, heading included. */
function foldHeadings(page: string): string[] {
  const out: string[] = [];
  const re = /<details class="card section-fold[^>]*>\s*<summary>([^]*?)<\/summary>/g;
  for (let m = re.exec(page); m; m = re.exec(page)) out.push(m[1]);
  return out;
}

describe("Forecast tabs fold every section (td-aae2f6)", () => {
  it("has no unfolding cards left, apart from the loading skeleton", () => {
    for (const path of [...Object.values(TABS), ...CARDS]) {
      const cards = markup(source(path)).match(/<section class="card[^>]*>/g) ?? [];
      // /forecast's streamed-results placeholder is the only plain card.
      expect(cards.length, path).toBe(path === TABS.area ? 1 : 0);
    }
    expect(source(TABS.area)).toMatch(/<section class="card">\s*<Skeleton /);
  });

  it("makes each card a <details> with an h2 heading, open unless it was closed before", () => {
    const counts = { area: 6, species: 6, data: 6 } as const;
    for (const [tab, path] of Object.entries(TABS) as [keyof typeof TABS, string][]) {
      const page = source(path);
      const headings = foldHeadings(page);
      expect(headings.length, tab).toBe(counts[tab]);
      for (const h of headings) expect(h.trim(), tab).toMatch(/^<h2[^>]*>[^]*<\/h2>$/);
    }
    // Closed before this change, and still closed by default: Adjusted
    // source values, and Failed loads (open only for a failed-load landing).
    const data = source(TABS.data);
    expect(data).toContain('<details class="card section-fold correction-section" id="adjusted-values">');
    expect(data).toContain('<details class="card section-fold failed-section" id="failed-loads" bind:open={failedOpen}>');
    for (const path of CARDS) expect(source(path)).toMatch(/<details class="card section-fold" id="[^"]+" open>\s*<summary><h2 /);
  });

  it("keeps links and buttons out of fold headings", () => {
    for (const path of [...Object.values(TABS), ...CARDS])
      for (const h of foldHeadings(source(path))) {
        expect(h, path).not.toContain("<a");
        expect(h, path).not.toContain("<button");
      }
    // The county's map link and the inventory's Reload moved under the heading.
    expect(source(TABS.species)).toMatch(/<\/h2><\/summary>\s*<!--[^]*?-->\s*<p class="countymap">/);
    expect(source(TABS.data)).toMatch(/<\/h2><\/summary>\s*<!--[^]*?-->\s*<div class="section-head">\s*<button/);
  });
});

describe("On this page (td-aae2f6)", () => {
  it("sits under each tab's intro and links only to folding cards", () => {
    for (const [tab, path] of Object.entries(TABS)) {
      const page = source(path);
      expect(page, tab).toContain('import OnThisPage, {');
      expect(markup(page), tab).toContain("<OnThisPage sections={onPageSections} />");
      const ids = [...page.matchAll(/(?:out\.push\(|\[)\{ id: "([a-z-]+)", label: /g)].map((m) => m[1]);
      expect(ids.length, tab).toBeGreaterThanOrEqual(4);
      // A section may be a shared card (Other sources on Hotspots & data).
      const withCards = page + CARDS.map(source).join("");
      for (const id of ids) expect(withCards, `${tab} #${id}`).toMatch(new RegExp(`<details class="card section-fold[^"]*" id="${id}"`));
    }
    // Other-source cards are listed by their own ids.
    expect(source(TABS.area)).toContain("out.push({ id: `ext-near-${src.id}`, label: src.name })");
    expect(source(CARDS[0])).toContain('id="ext-near-{id}"');
    expect(source(TABS.species)).toContain("out.push({ id: `ext-reports-${c.source.id}`, label: c.source.name })");
    expect(source(CARDS[1])).toContain('id="ext-reports-{c.source.id}"');
    expect(source(CARDS[2])).toContain('id="external-sources"');
  });

  it("opens a folded section before jumping, from a link or an arriving fragment", () => {
    const strip = source("src/lib/components/OnThisPage.svelte");
    expect(strip).toMatch(/export async function jumpToSection[^]*?openEnclosingDetails\(target\);[^]*?scrollIntoView/);
    expect(strip).toContain("afterNavigate(() => void revealHash());");
    expect(strip).toContain('window.addEventListener("hashchange", onHash);');
    expect(strip).toContain("if (!shouldEnhanceSectionLink(event)) return;");
    // The "… reported within … ↓" pointer takes the same path.
    expect(source(TABS.area)).toContain("void jumpToSection(`ext-near-${x.id}`);");
    // A ?show= / failed-load / preselect landing opens a section folded earlier in the visit.
    expect(source(TABS.data)).toMatch(/openEnclosingDetails\(el\);\s*el\.scrollIntoView\(\{ block: "start" \}\);/);
  });
});
