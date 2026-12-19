/**
 * The box eBird's species map opens on for a Field Guide place (td-f5b8a3).
 * Reads saved data only; the link it feeds makes no eBird request.
 *
 *   country, state   the region's stored bounds (0047; every country and
 *                    state has them on prod, 2026-12-18)
 *   county           the extent of its saved hotspots (0110), padded
 *   hotspot          about 1.5 km around its saved coordinates
 *   searched place   the search circle
 *
 * Null when no honest box exists: a hotspot with no saved coordinates, a
 * county with no saved hotspots (never its whole state under the county's
 * name, CODEX1), or a place across the ±180° line. The caller shows no link
 * rather than a map of somewhere else.
 */
import { query } from "$lib/db";
import type { MapBox } from "$lib/ebird-map";
import { HOTSPOT_MAP_KM, pointMapBox } from "$lib/ebird-map";
import { MILES_TO_KM } from "$lib/geo";
import { regionLevel } from "$lib/region-code";
import { getRegion } from "$server/regions";
import type { ResolvedGuideLocation } from "$server/guide-location";
import type { PlaceState } from "$server/place-state";

async function regionBox(code: string | null): Promise<MapBox | null> {
  return code ? ((await getRegion(code))?.box ?? null) : null;
}

type Extent = { min_lat: number; max_lat: number; min_lon: number; max_lon: number };

/**
 * The extent padded by HOTSPOT_MAP_KM, or null for a county whose hotspots
 * straddle ±180° (US-AK-016 runs -179.06..179.65 on prod): plain min/max
 * would open on nearly the whole globe. The extent's corners need not be
 * hotspots, so each edge is padded at the latitude where the pad is widest
 * (the one farthest from the equator), and any pad that would cross the
 * date line drops the box (CODEX1 td-f5b8a3).
 */
function padded(r: Extent): MapBox | null {
  if (r.max_lon - r.min_lon > 180) return null;
  const far = Math.abs(r.min_lat) >= Math.abs(r.max_lat) ? r.min_lat : r.max_lat;
  const pads = [
    pointMapBox(far, r.min_lon, HOTSPOT_MAP_KM),
    pointMapBox(far, r.max_lon, HOTSPOT_MAP_KM),
    pointMapBox(r.min_lat, r.min_lon, HOTSPOT_MAP_KM),
    pointMapBox(r.max_lat, r.max_lon, HOTSPOT_MAP_KM),
  ];
  if (pads.some((b) => b == null)) return null;
  const boxes = pads as MapBox[];
  return {
    minLat: Math.min(...boxes.map((b) => b.minLat)),
    maxLat: Math.max(...boxes.map((b) => b.maxLat)),
    minLon: Math.min(...boxes.map((b) => b.minLon)),
    maxLon: Math.max(...boxes.map((b) => b.maxLon)),
  };
}

/** Saved hotspots' extent per county, padded by HOTSPOT_MAP_KM (one query). */
async function countyExtents(counties: readonly string[]): Promise<Map<string, MapBox>> {
  if (counties.length === 0) return new Map();
  const { rows } = await query<Extent & { code: string }>(
    `SELECT subnational2_code AS code, min(lat) AS min_lat, max(lat) AS max_lat,
            min(lng) AS min_lon, max(lng) AS max_lon
       FROM ebird_locations WHERE subnational2_code = ANY($1::text[])
      GROUP BY subnational2_code`,
    [counties],
  );
  const out = new Map<string, MapBox>();
  for (const r of rows) {
    const box = padded(r);
    if (box) out.set(r.code, box);
  }
  return out;
}

/** The county's saved hotspots' extent, padded by HOTSPOT_MAP_KM. */
export async function countyBox(county: string): Promise<MapBox | null> {
  return (await countyExtents([county])).get(county) ?? null;
}

/**
 * Map boxes for a list of eBird regions (td-f5b8a3, Where to find's county
 * and state rows): a country or state its stored bounds; a county its saved
 * hotspots' extent. Codes with no honest box are absent (no link).
 */
export async function placeMapBoxes(codes: readonly string[]): Promise<Record<string, MapBox>> {
  const unique = [...new Set(codes)];
  const extents = await countyExtents(unique.filter((c) => regionLevel(c) === "subnational2"));
  const out: Record<string, MapBox> = {};
  for (const code of unique) {
    const box = regionLevel(code) === "subnational2" ? (extents.get(code) ?? null) : await regionBox(code);
    if (box) out[code] = box;
  }
  return out;
}

async function hotspotBox(locId: string): Promise<MapBox | null> {
  const r = (
    await query<{ lat: number; lng: number }>(
      `SELECT lat, lng FROM ebird_locations
        WHERE loc_id = $1 AND lat IS NOT NULL AND lng IS NOT NULL`,
      [locId],
    )
  ).rows[0];
  return r ? pointMapBox(r.lat, r.lng, HOTSPOT_MAP_KM) : null;
}

export async function guideMapBox(location: ResolvedGuideLocation): Promise<MapBox | null> {
  const { ancestry } = location;
  switch (location.kind) {
    case "map":
      return location.map
        ? pointMapBox(location.map.lat, location.map.lng, location.map.dist * MILES_TO_KM)
        : null;
    case "country":
      return regionBox(ancestry.country);
    case "region":
      return regionBox(ancestry.region);
    case "county":
      return countyBox(ancestry.county!);
    case "hotspot":
      return ancestry.hotspot ? hotspotBox(ancestry.hotspot) : null;
  }
}

/**
 * What the species page's "all years" eBird map link covers. "around" is a
 * map view centred on home reaching about `km` north, south, east and west:
 * eBird's map takes a box, not a distance, so its corners reach farther and
 * the label never says "within" (CODEX1 td-f5b8a3).
 */
export type HomeMapArea =
  | { kind: "around"; km: number; box: MapBox }
  | { kind: "state"; name: string; box: MapBox };

/** The widest Nearest distance; "any distance" falls back to it when the
 * home's state can't be told or has no stored bounds. */
const ANY_FALLBACK_KM = 500;

/**
 * The box for the species page's Nearest section (td-f5b8a3), centred on the
 * saved home like the section itself: the chosen distance, or for "any
 * distance" the home's state (Forecast's rule, place-state.ts).
 */
export async function homeMapArea(
  home: { lat: number; lon: number },
  nearestKm: number | "any",
  stateOf: (lat: number, lon: number) => Promise<PlaceState>,
): Promise<HomeMapArea | null> {
  const around = (km: number): HomeMapArea | null => {
    const box = pointMapBox(home.lat, home.lon, km);
    return box ? { kind: "around", km, box } : null;
  };
  if (nearestKm !== "any") return around(nearestKm);
  const state: PlaceState = await stateOf(home.lat, home.lon).catch(() => ({ kind: "unknown" }));
  const box = state.kind === "state" ? await regionBox(state.code) : null;
  if (box && box.minLon <= box.maxLon && state.kind === "state") return { kind: "state", name: state.name, box };
  return around(ANY_FALLBACK_KM);
}
