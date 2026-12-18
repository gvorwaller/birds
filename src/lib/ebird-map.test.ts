/** td-f5b8a3: links to eBird's species map on a place, all years. */
import { describe, expect, it } from "vitest";
import { ebirdMapHref } from "./ebird-map";

const params = (href: string | null) => Object.fromEntries(new URL(href!).searchParams);

describe("ebirdMapHref", () => {
  it("builds eBird's own map link: the species, all years, the box as env.min/max X/Y", () => {
    const href = ebirdMapHref("whiwag", { minLat: 30.415, maxLat: 30.445, minLon: -84.318, maxLon: -84.283 });
    expect(href).toBe(
      "https://ebird.org/map/whiwag?yr=all&env.minX=-84.318&env.minY=30.415&env.maxX=-84.283&env.maxY=30.445",
    );
  });

  it("rounds outward to three decimals, so the box never shrinks", () => {
    const href = ebirdMapHref("whiwag", { minLat: 30.41549, maxLat: 30.44501, minLon: -84.31801, maxLon: -84.28299 });
    expect(params(href)).toMatchObject({
      "env.minX": "-84.319",
      "env.minY": "30.415",
      "env.maxX": "-84.282",
      "env.maxY": "30.446",
    });
  });

  it("clamps to the globe and opens a box wrapping 180° on the full longitude span", () => {
    expect(params(ebirdMapHref("x", { minLat: -95, maxLat: 95, minLon: -200, maxLon: 200 }))).toMatchObject({
      "env.minX": "-180",
      "env.minY": "-90",
      "env.maxX": "180",
      "env.maxY": "90",
    });
    expect(params(ebirdMapHref("x", { minLat: 51, maxLat: 53, minLon: 172, maxLon: -178 }))).toMatchObject({
      "env.minX": "-180",
      "env.maxX": "180",
      "env.minY": "51",
      "env.maxY": "53",
    });
  });

  it("no box, an unusable box or no species is no link", () => {
    expect(ebirdMapHref("whiwag", null)).toBeNull();
    expect(ebirdMapHref("", { minLat: 1, maxLat: 2, minLon: 1, maxLon: 2 })).toBeNull();
    expect(ebirdMapHref("whiwag", { minLat: Number.NaN, maxLat: 2, minLon: 1, maxLon: 2 })).toBeNull();
    expect(ebirdMapHref("whiwag", { minLat: 3, maxLat: 2, minLon: 1, maxLon: 2 })).toBeNull();
  });

  it("encodes the species code into the path", () => {
    expect(ebirdMapHref("x/../y", { minLat: 1, maxLat: 2, minLon: 1, maxLon: 2 })).toMatch(
      /^https:\/\/ebird\.org\/map\/x%2F\.\.%2Fy\?/,
    );
  });
});
