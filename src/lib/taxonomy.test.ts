import { describe, expect, it } from "vitest";
import {
  sortTaxonomyGroups,
  taxonomyHref,
  taxonomyOrderId,
  taxonomySort,
  taxonomySpeciesId,
  taxonomyTargetHash,
  UNCLASSIFIED_ORDER,
} from "./taxonomy";

const fam = (code: string, name: string | null, scientificName: string | null = null) => ({ code, name, scientificName });
// Input arrives in taxonomic order, as taxonomySummary() returns it.
const groups = [
  { name: "Struthioniformes", families: [fam("struth1", "Ostriches")] },
  { name: UNCLASSIFIED_ORDER, families: [fam("x1", null, "Incertae")] },
  { name: "Anseriformes", families: [fam("anatid1", "Ducks, Geese, and Waterfowl"), fam("anhimi1", "Screamers"), fam("anseran1", "Magpie Goose")] },
  { name: "accipitriformes", families: [fam("pandio1", null, "Pandionidae")] },
];

describe("taxonomy sort (td-f28538)", () => {
  it("defaults to alphabetical and allows taxonomic only when ordering is loaded", () => {
    expect(taxonomySort(null)).toBe("name");
    expect(taxonomySort("bogus")).toBe("name");
    expect(taxonomySort("taxonomic")).toBe("taxonomic");
    expect(taxonomySort("taxonomic", false)).toBe("name");
  });

  it("sorts orders and families by name, case-insensitively, keeping unclassified last", () => {
    const sorted = sortTaxonomyGroups(groups, "name");
    expect(sorted.map((g) => g.name)).toEqual(["accipitriformes", "Anseriformes", "Struthioniformes", UNCLASSIFIED_ORDER]);
    expect(sorted[1].families.map((f) => f.code)).toEqual(["anatid1", "anseran1", "anhimi1"]);
    // Falls back to the scientific name when there is no common name.
    expect(sortTaxonomyGroups([{ name: "O", families: [fam("b", null, "Zeta"), fam("a", "Alpha")] }], "name")[0].families.map((f) => f.code)).toEqual(["a", "b"]);
  });

  it("keeps taxonomic input order, with unclassified last, and does not mutate input", () => {
    const before = JSON.stringify(groups);
    const sorted = sortTaxonomyGroups(groups, "taxonomic");
    expect(sorted.map((g) => g.name)).toEqual(["Struthioniformes", "Anseriformes", "accipitriformes", UNCLASSIFIED_ORDER]);
    expect(sorted[1].families.map((f) => f.code)).toEqual(["anatid1", "anhimi1", "anseran1"]);
    expect(JSON.stringify(groups)).toBe(before);
  });

  it("writes sort into links only when it is not the default", () => {
    expect(taxonomyHref(null, undefined, "Passeriformes")).toBe("/taxonomy?order=Passeriformes#order-Passeriformes");
    expect(taxonomyHref(null, undefined, "Passeriformes", "name")).toBe("/taxonomy?order=Passeriformes#order-Passeriformes");
    expect(taxonomyHref(null, undefined, "Passeriformes", "taxonomic")).toBe("/taxonomy?order=Passeriformes&sort=taxonomic#order-Passeriformes");
    expect(taxonomyOrderId("Classification unavailable")).toBe("order-Classification%20unavailable");
  });

  it("ends each link in the fragment of what it opens, so it lands there without JavaScript", () => {
    expect(taxonomyHref("tyrann2", undefined, "Passeriformes")).toBe("/taxonomy?family=tyrann2&order=Passeriformes#family-title");
    expect(taxonomyHref("pandio1", "osprey")).toBe("/taxonomy?family=pandio1&focus=osprey#taxon-osprey");
    expect(taxonomyHref()).toBe("/taxonomy");
    expect(taxonomyTargetHash(null, "osprey", null)).toBe("");
    expect(taxonomySpeciesId("osprey")).toBe("taxon-osprey");
  });
});
