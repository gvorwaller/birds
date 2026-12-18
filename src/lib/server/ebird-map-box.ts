/**
 * The box eBird's species map opens on for a Field Guide place (td-f5b8a3).
 * Reads saved data only; the link it feeds makes no eBird request.
 *
 *   country, state   the region's stored bounds (0047; every country and
 *                    state has them on prod, 2026-12-18)
 *   county           the extent of its saved hotspots (0110), padded; the
 *                    state's bounds until the catalog has named them
 *   hotspot          about 1.5 km around its saved coordinates
 *   searched place   the search circle
 *
 * Null when no honest box exists (a hotspot with no saved coordinates):
 * the caller shows no link rather than a map of somewhere else.
 */
import { query } from "$lib/db";
import type { MapBox } from "$lib/ebird-map";
import { HOTSPOT_MAP_KM } from "$lib/ebird-map";
import { MILES_TO_KM } from "$lib/geo";
import { boxAround } from "$server/external-sources/near";
import { getRegion } from "$server/regions";
import type { ResolvedGuideLocation } from "$server/guide-location";
import type { PlaceState } from "$server/place-state";

async function regionBox(code: string | null): Promise<MapBox | null> {
  return code ? ((await getRegion(code))?.box ?? null) : null;
}

/** The county's saved hotspots' extent, padded by HOTSPOT_MAP_KM. */
export async function countyBox(county: string): Promise<MapBox | null> {
  const r = (
    await query<{ min_lat: number | null; max_lat: number; min_lon: number; max_lon: number }>(
      `SELECT min(lat) AS min_lat, max(lat) AS max_lat, min(lng) AS min_lon, max(lng) AS max_lon
         FROM ebird_locations WHERE subnational2_code = $1`,
      [county],
    )
  ).rows[0];
  if (!r || r.min_lat == null) return null;
  const lo = boxAround(r.min_lat, r.min_lon, HOTSPOT_MAP_KM);
  const hi = boxAround(r.max_lat, r.max_lon, HOTSPOT_MAP_KM);
  return { minLat: lo.minLat, minLon: lo.minLon, maxLat: hi.maxLat, maxLon: hi.maxLon };
}

async function hotspotBox(locId: string): Promise<MapBox | null> {
  const r = (
    await query<{ lat: number; lng: number }>(
      `SELECT lat, lng FROM ebird_locations
        WHERE loc_id = $1 AND lat IS NOT NULL AND lng IS NOT NULL`,
      [locId],
    )
  ).rows[0];
  return r ? boxAround(r.lat, r.lng, HOTSPOT_MAP_KM) : null;
}

export async function guideMapBox(location: ResolvedGuideLocation): Promise<MapBox | null> {
  const { ancestry } = location;
  switch (location.kind) {
    case "map":
      return location.map
        ? boxAround(location.map.lat, location.map.lng, location.map.dist * MILES_TO_KM)
        : null;
    case "country":
      return regionBox(ancestry.country);
    case "region":
      return regionBox(ancestry.region);
    case "county":
      return (await countyBox(ancestry.county!)) ?? regionBox(ancestry.region);
    case "hotspot":
      return ancestry.hotspot ? hotspotBox(ancestry.hotspot) : null;
  }
}

/** What the species page's "all years" eBird map link covers. */
export type HomeMapArea =
  | { kind: "within"; km: number; box: MapBox }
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
): Promise<HomeMapArea> {
  if (nearestKm !== "any")
    return { kind: "within", km: nearestKm, box: boxAround(home.lat, home.lon, nearestKm) };
  const state: PlaceState = await stateOf(home.lat, home.lon).catch(() => ({ kind: "unknown" }));
  const box = state.kind === "state" ? await regionBox(state.code) : null;
  if (box && state.kind === "state") return { kind: "state", name: state.name, box };
  return { kind: "within", km: ANY_FALLBACK_KM, box: boxAround(home.lat, home.lon, ANY_FALLBACK_KM) };
}
