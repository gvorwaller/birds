/**
 * td-f5b8a3: the box eBird's species map opens on, from saved data only.
 *
 * Shared birds_test: own fixtures only. Per-run L992… hotspots carrying a
 * per-run county code under the real US-FL (deleted by exact id), read
 * against the seeded US and US-FL bounds. No eBird or other provider calls.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomInt, randomUUID } from "node:crypto";
import { query } from "$lib/db";
import { HOTSPOT_MAP_KM } from "$lib/ebird-map";
import { boxAround, MILES_TO_KM } from "$lib/geo";
import { countyBox, guideMapBox, homeMapArea, placeMapBoxes } from "./ebird-map-box";
import { savedOfficialHotspot } from "./hotspot-page";
import type { ResolvedGuideLocation } from "./guide-location";
import { getRegion } from "./regions";

const dbUp = await query("SELECT 1")
  .then(() => true)
  .catch(() => false);

const tag = randomUUID().replaceAll("-", "").slice(0, 4).toUpperCase();
const COUNTY = `US-FL-Q${tag.slice(0, 4)}`;
const EMPTY_COUNTY = `US-FL-R${tag.slice(0, 4)}`;
const DATELINE_COUNTY = `US-AK-Q${tag.slice(0, 4)}`;
const base = 992_000_000_000 + randomInt(0, 9_000_000) * 1_000;
const locs: string[] = [];

async function hotspot(lat: number, lng: number, county: string | null, state = "US-FL", source = "official") {
  const id = `L${base + locs.length}`;
  locs.push(id);
  await query(
    `INSERT INTO ebird_locations (loc_id, loc_name, lat, lng, coord_source, coord_fetched_at, subnational1_code, subnational2_code)
     VALUES ($1, 'Map box fixture', $2, $3, $4::text, CASE WHEN $4::text = 'official' THEN NOW() END, $5, $6)`,
    [id, lat, lng, source, state, county],
  );
  return id;
}

/** A resolved selection with only the fields guideMapBox reads. */
function at(
  kind: ResolvedGuideLocation["kind"],
  ancestry: Partial<ResolvedGuideLocation["ancestry"]>,
  map: ResolvedGuideLocation["map"] = null,
): ResolvedGuideLocation {
  return {
    kind,
    ancestry: { country: null, region: null, county: null, hotspot: null, ...ancestry },
    map,
  } as ResolvedGuideLocation;
}

describe.skipIf(!dbUp)("eBird map box (td-f5b8a3)", () => {
  afterAll(async () => {
    await query("DELETE FROM ebird_locations WHERE loc_id = ANY($1::text[])", [locs]);
    const left = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM ebird_locations WHERE loc_id = ANY($1::text[]) OR subnational2_code IN ($2, $3, $4)",
      [locs, COUNTY, EMPTY_COUNTY, DATELINE_COUNTY],
    );
    expect(left.rows[0].n).toBe(0);
  });

  it("a county opens on its saved hotspots' extent, padded; none saved is no box", async () => {
    await hotspot(30.1, -84.6, COUNTY);
    await hotspot(30.6, -84.1, COUNTY);
    await hotspot(29.0, -82.0, null); // in the state, not the county
    const box = await countyBox(COUNTY);
    // Latitude pads from the south and north edges; longitude pads at the
    // edge farthest from the equator, where they are widest.
    const lo = boxAround(30.1, -84.6, HOTSPOT_MAP_KM);
    const hi = boxAround(30.6, -84.1, HOTSPOT_MAP_KM);
    const west = boxAround(30.6, -84.6, HOTSPOT_MAP_KM);
    expect(box).toEqual({ minLat: lo.minLat, minLon: west.minLon, maxLat: hi.maxLat, maxLon: hi.maxLon });
    expect(await countyBox(EMPTY_COUNTY)).toBeNull();
  });

  it("each kind of place: country and state bounds, county extent or the state's, hotspot, search circle", async () => {
    const us = (await getRegion("US"))!.box;
    const fl = (await getRegion("US-FL"))!.box;
    expect(us).not.toBeNull();
    expect(fl).not.toBeNull();
    expect(await guideMapBox(at("country", { country: "US" }))).toEqual(us);
    expect(await guideMapBox(at("region", { country: "US", region: "US-FL" }))).toEqual(fl);
    expect(await guideMapBox(at("county", { country: "US", region: "US-FL", county: COUNTY }))).toEqual(
      await countyBox(COUNTY),
    );
    // A county with no saved hotspots has no box: never its whole state
    // under the county's name (CODEX1).
    expect(await guideMapBox(at("county", { country: "US", region: "US-FL", county: EMPTY_COUNTY }))).toBeNull();

    const spot = await hotspot(30.4297796, -84.3005751, COUNTY);
    expect(await guideMapBox(at("hotspot", { country: "US", region: "US-FL", county: COUNTY, hotspot: spot }))).toEqual(
      boxAround(30.4297796, -84.3005751, HOTSPOT_MAP_KM),
    );
    // A hotspot with no saved coordinates: no box, never somewhere else.
    expect(
      await guideMapBox(at("hotspot", { country: "US", region: "US-FL", hotspot: `L${base + 999}` })),
    ).toBeNull();

    const circle = { place: "Tallahassee", lat: 30.44, lng: -84.28, dist: 10, coordinateMissing: 0 };
    expect(await guideMapBox(at("map", {}, circle))).toEqual(boxAround(30.44, -84.28, 10 * MILES_TO_KM));
  });

  it("Where to find's rows: a state its bounds, a county its saved extent; an empty county or unknown code absent", async () => {
    await hotspot(30.2, -84.5, COUNTY);
    const fl = (await getRegion("US-FL"))!.box;
    const boxes = await placeMapBoxes(["US-FL", COUNTY, EMPTY_COUNTY, "QV-ZZ", COUNTY]);
    expect(boxes).toEqual({ "US-FL": fl, [COUNTY]: await countyBox(COUNTY) });
    expect(await placeMapBoxes([])).toEqual({});
  });

  it("across the ±180° line: no box, never a strip round the globe (CODEX1)", async () => {
    // An Aleutian-style county whose hotspots straddle the date line.
    await hotspot(51.9, -179.06, DATELINE_COUNTY, "US-AK");
    await hotspot(52.0, 179.65, DATELINE_COUNTY, "US-AK");
    expect(await countyBox(DATELINE_COUNTY)).toBeNull();
    expect(await placeMapBoxes([DATELINE_COUNTY])).toEqual({});
    // Crossed corners: the far-north hotspot sits by the line, the far-west
    // one does not; the padded western edge would still cross it.
    const crossed = `US-AK-R${tag.slice(0, 4)}`;
    await hotspot(53, -179.978, crossed, "US-AK");
    await hotspot(51, -179.91, crossed, "US-AK");
    try {
      expect(await countyBox(crossed)).toBeNull();
    } finally {
      await query("DELETE FROM ebird_locations WHERE subnational2_code = $1 AND loc_id = ANY($2::text[])", [crossed, locs]);
    }
    const edge = await hotspot(51.95, 179.999, null, "US-AK");
    expect(await guideMapBox(at("hotspot", { country: "US", region: "US-AK", hotspot: edge }))).toBeNull();
    const circle = { place: "Date line", lat: -17.7, lng: 179.99, dist: 10, coordinateMissing: 0 };
    expect(await guideMapBox(at("map", {}, circle))).toBeNull();
    const never = async () => {
      throw new Error("not asked");
    };
    expect(await homeMapArea({ lat: -17.7, lon: 179.99 }, 50, never)).toBeNull();
  });

  it("a hotspot's saved official record stands in for its expired caches; an observed one does not", async () => {
    const official = await hotspot(30.4297796, -84.3005751, COUNTY);
    expect(await savedOfficialHotspot(official)).toMatchObject({
      locId: official,
      locName: "Map box fixture",
      lat: 30.4297796,
      lng: -84.3005751,
      countyCode: COUNTY,
      stateCode: "US-FL",
      isHotspot: true,
    });
    const observed = await hotspot(30.5, -84.2, null, "US-FL", "observation");
    expect(await savedOfficialHotspot(observed)).toBeNull();
    expect(await savedOfficialHotspot(`L${base + 998}`)).toBeNull();
  });

  it("the species page's home area: around home by the chosen distance, else the home's state, else 500 km", async () => {
    const home = { lat: 30.26, lon: -81.64 };
    const never = async () => {
      throw new Error("not asked");
    };
    expect(await homeMapArea(home, 50, never)).toEqual({
      kind: "around",
      km: 50,
      box: boxAround(30.26, -81.64, 50),
    });
    const fl = (await getRegion("US-FL"))!.box;
    expect(
      await homeMapArea(home, "any", async () => ({ kind: "state", code: "US-FL", name: "Florida", hasData: true })),
    ).toEqual({ kind: "state", name: "Florida", box: fl });
    const wide = { kind: "around", km: 500, box: boxAround(30.26, -81.64, 500) };
    expect(await homeMapArea(home, "any", async () => ({ kind: "unknown" }))).toEqual(wide);
    // A state code the regions table lacks, or a failed lookup: the wide box.
    expect(
      await homeMapArea(home, "any", async () => ({ kind: "state", code: "QV-ZZ", name: "Nowhere", hasData: false })),
    ).toEqual(wide);
    expect(await homeMapArea(home, "any", never)).toEqual(wide);
  });
});
