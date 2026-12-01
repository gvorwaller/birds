import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const page = readFileSync(resolve(process.cwd(), "src/routes/taxonomy/+page.svelte"), "utf8");

describe("Taxonomy page sections and in-page navigation (td-f28538)", () => {
  it("folds the intro (closed), the order list, the family description and its species", () => {
    expect(page).toContain('<details class="card intro">\n    <summary><h2>Understanding bird taxonomy</h2></summary>');
    expect(page).toContain('<details class="card" open>\n    <summary><h2>Browse taxonomy</h2></summary>');
    expect(page).toContain('<summary><h2 id="family-title">{familyName}</h2></summary>');
    expect(page).toMatch(/<summary><h2>Species in \{familyName\}/);
    expect(page).not.toContain('<section class="card"');
  });

  it("keeps the reader's place on order, family, breadcrumb and sort links", () => {
    const disclosures = page.match(/<a class="disclosure"[^>]*>/g) ?? [];
    expect(disclosures.length).toBeGreaterThanOrEqual(3);
    for (const a of disclosures) expect(a).toContain("data-sveltekit-noscroll");
    expect(page).toMatch(/<p class="crumbs">\{#if data\.selected\?\.order\}<a [^>]*data-sveltekit-noscroll/);
    for (const a of page.match(/<a href=\{sortHref\([^>]*>/g) ?? []) expect(a).toContain("data-sveltekit-noscroll");
    expect(page).toContain("afterNavigate(");
    expect(page).toMatch(/<p class="list-end"><a [^>]*data-sveltekit-noscroll data-sveltekit-keepfocus/);
  });
});
