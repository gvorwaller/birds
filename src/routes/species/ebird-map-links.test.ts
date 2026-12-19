// td-f5b8a3: links to eBird's species map on the Field guide's place and on
// the species page's Nearest section (all years; a link only).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import GuideSpeciesRow from "$components/GuideSpeciesRow.svelte";
import type { GuideResult } from "$server/species-enrichment";

const result = {
  species_code: "whiwag",
  com_name: "White Wagtail",
  sci_name: "Motacilla alba",
  family: "Wagtails and Pipits",
  tags: [],
  tags_available: true,
  iucn_status: null,
  field_craft: null,
  seen: true,
  wiki_status: null,
  wiki_fetched_at: null,
  has_prose: false,
  photo: null,
  match_provenance: null,
} as unknown as GuideResult;
const MAP = "https://ebird.org/map/whiwag?yr=all&env.minX=-84.318&env.minY=30.415&env.maxX=-84.283&env.maxY=30.445";
const rowHtml = (props: Record<string, unknown>) =>
  render(GuideSpeciesRow, { props: { row: result, href: "/species/whiwag", selectedTags: new Set<string>(), ...props } }).body;

describe("Field guide row: Sightings on eBird's map (td-f5b8a3)", () => {
  it("with a place: a new-tab link outside the row's own link, named for the species and place", () => {
    const body = rowHtml({ mapHref: MAP, placeLabel: "Lake Elberta" });
    const rowLink = body.slice(body.indexOf('<a class="row'), body.indexOf("</a>", body.indexOf('<a class="row')));
    expect(rowLink).not.toContain("ebird.org/map");
    const link = body.slice(body.indexOf('<p class="map-link'));
    expect(link).toContain(`href="${MAP.replaceAll("&", "&amp;")}"`);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener"');
    expect(link).toContain(`aria-label="Sightings on eBird's map: White Wagtail, Lake Elberta, all years (opens eBird)"`);
    expect(link).toContain("Sightings on eBird's map ↗</a>");
  });

  it("no place (or no box): no link", () => {
    expect(rowHtml({})).not.toContain("ebird.org/map");
    expect(rowHtml({ mapHref: null, placeLabel: "Lake Elberta" })).not.toContain("map-link");
  });
});

describe("pages wire the links from saved boxes (td-f5b8a3)", () => {
  const list = readFileSync(resolve(process.cwd(), "src/routes/species/+page.svelte"), "utf8");
  const listLoader = readFileSync(resolve(process.cwd(), "src/routes/species/+page.server.ts"), "utf8");
  const species = readFileSync(resolve(process.cwd(), "src/routes/species/[code]/+page.svelte"), "utf8");
  const speciesLoader = readFileSync(resolve(process.cwd(), "src/routes/species/[code]/+page.server.ts"), "utf8");

  it("the Field guide passes each row eBird's map of the list's place and says what it is for", () => {
    expect(listLoader).toContain("ebirdMapBox: await ebirdMapBoxP");
    expect(list).toContain("mapHref={ebirdMapHref(r.species_code, data.location?.ebirdMapBox ?? null)}");
    // The note shows only when the row links can (CODEX1: a wrapped box has no link).
    expect(list).toContain('{#if ebirdMapHref("x", data.location?.ebirdMapBox ?? null) && data.results.length > 0}');
    expect(list).toContain("opens eBird's map of this place with every year shown");
  });

  it("the species page's Nearest section links every year around home", () => {
    expect(speciesLoader).toContain("nearestMapArea: home");
    expect(species).toContain("ebirdMapHref(data.taxon.species_code, data.nearestMapArea?.box ?? null)");
    const nearest = species.slice(species.indexOf("{#if hasNearestReports}"), species.indexOf("Check nearest reports</a"));
    expect(nearest).toContain("For older sightings and their checklists:");
    expect(nearest).toContain("on eBird's map ↗</a");
  });

  it("the species page's header links every year's sightings, outside any fold", () => {
    const head = species.slice(species.indexOf('<header class="page-head">'), species.indexOf("</header>"));
    expect(head).toContain("{#if nearestMapHref && data.nearestMapArea}");
    expect(head).toContain("every year, on eBird's map ↗</a");
    expect(head).toContain("its points open the dates and checklists");
  });
});

describe("owner's path: hotspot page and Where to find (td-f5b8a3)", () => {
  const hotspot = readFileSync(resolve(process.cwd(), "src/routes/hotspots/[locId]/+page.svelte"), "utf8");
  const forecast = readFileSync(resolve(process.cwd(), "src/routes/forecast/species/+page.svelte"), "utf8");
  const forecastLoader = readFileSync(resolve(process.cwd(), "src/routes/forecast/species/+page.server.ts"), "utf8");

  it("each species on the hotspot's monthly list links eBird's map around the hotspot", () => {
    const monthly = hotspot.slice(hotspot.indexOf('<ul class="mspecies">'), hotspot.indexOf("</ul>", hotspot.indexOf('<ul class="mspecies">')));
    expect(monthly).toContain("{@const mapHref = hotspotMapHref(sp.speciesCode, data.lat, data.lng)}");
    expect(hotspot).toContain('{#if hotspotMapHref("x", data.lat, data.lng)}');
    expect(monthly).toContain("eBird map ↗</a");
    expect(monthly).toContain('target="_blank"');
  });

  it("Where to find links the region, each county, the drilled county and each hotspot", () => {
    expect(forecastLoader).toContain("mapBoxes,");
    expect(forecastLoader).toContain("regionMapBox: region ? (placeBoxes[region.code] ?? null) : null");
    expect(forecastLoader).toContain("countyMapBox: county ? (placeBoxes[county.code] ?? null) : null");
    expect(forecast).toContain("ebirdMapHref(data.taxon.species_code, data.regionMapBox)");
    expect(forecast).toContain("every year, on eBird's map ↗</a");
    expect(forecast.match(/href=\{countyMapHref\(c\.code\)\}/g)).toHaveLength(2);
    expect(forecast).toContain("ebirdMapHref(data.taxon.species_code, data.countyMapBox)");
    expect(forecast.match(/href=\{hotspotMapHref\(data\.taxon\.species_code, sel\.lat, sel\.lng\)\}/g)).toHaveLength(2);
  });
});
