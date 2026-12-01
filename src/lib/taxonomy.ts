export type TaxonomySort = "name" | "taxonomic";

/** Label for families with no order in the loaded taxonomy; always listed last. */
export const UNCLASSIFIED_ORDER = "Classification unavailable";

/**
 * The Taxonomy browser's sort (td-f28538). Alphabetical is the default; only an
 * explicit `taxonomic` selects taxonomic order, and only when the loaded
 * taxonomy carries an ordering at all.
 */
export function taxonomySort(
  value: string | null | undefined,
  ordered = true,
): TaxonomySort {
  return value === "taxonomic" && ordered ? "taxonomic" : "name";
}

/**
 * A Taxonomy link. It ends in a fragment naming the most specific thing it
 * opens (the linked species, else the family description, else the order), so
 * the browser lands there natively without JavaScript, in a new tab and on
 * reload (td-f28538). With JavaScript the page places it itself.
 */
export function taxonomyHref(
  family?: string | null,
  focus?: string,
  order?: string | null,
  sort?: TaxonomySort,
): string {
  const p = new URLSearchParams();
  if (family) p.set("family", family);
  if (focus) p.set("focus", focus);
  if (order) p.set("order", order);
  // Alphabetical is the default, so only the non-default choice is written.
  if (sort === "taxonomic") p.set("sort", sort);
  return "/taxonomy" + (p.size ? "?" + p : "") + taxonomyTargetHash(family, focus, order);
}

/** Fragment for the element a Taxonomy view opens at; "" for the overview. */
export function taxonomyTargetHash(
  family?: string | null,
  focus?: string | null,
  order?: string | null,
): string {
  if (family && focus) return "#" + taxonomySpeciesId(focus);
  if (family) return "#family-title";
  if (order) return "#" + taxonomyOrderId(order);
  return "";
}

/** Stable element id for a species row in the family's species list. */
export function taxonomySpeciesId(code: string): string {
  return "taxon-" + code;
}

/** Stable element id for an order row, the scroll target when it is opened. */
export function taxonomyOrderId(order: string): string {
  return "order-" + encodeURIComponent(order);
}

interface SortableFamily {
  code: string;
  name: string | null;
  scientificName: string | null;
}

export function familyDisplayName(f: SortableFamily): string {
  return f.name ?? f.scientificName ?? f.code;
}

const collator = new Intl.Collator("en", { sensitivity: "base" });

/**
 * Orders and their families for display. Input arrives in taxonomic order, so
 * `taxonomic` keeps it; `name` sorts orders and the families inside each order
 * alphabetically. Families without an order stay last either way.
 */
export function sortTaxonomyGroups<
  F extends SortableFamily,
  G extends { name: string; families: F[] },
>(groups: G[], sort: TaxonomySort): G[] {
  const last = (g: G) => (g.name === UNCLASSIFIED_ORDER ? 1 : 0);
  if (sort === "taxonomic")
    return [...groups].sort((a, b) => last(a) - last(b));
  return groups
    .map((g) => ({
      ...g,
      families: [...g.families].sort(
        (a, b) =>
          collator.compare(familyDisplayName(a), familyDisplayName(b)) ||
          collator.compare(a.code, b.code),
      ),
    }))
    .sort((a, b) => last(a) - last(b) || collator.compare(a.name, b.name));
}
