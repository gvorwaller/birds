/**
 * Links to eBird's own species map, opened on a place with every year shown
 * (td-f5b8a3). The app keeps eBird's bar-chart totals, never individual
 * checklists; eBird's map is where each point opens its sightings and
 * checklists. A link only: no eBird request is made.
 *
 * eBird's map takes a box as env.minX/env.minY/env.maxX/env.maxY (longitude
 * is X) and `yr=all` for all years. eBird builds its own map links this way
 * (its Targets page: /map/<code>?yr=all&env.minX=-179.151&env.minY=18.91&…,
 * the United States' bounds), and the owner checked a Lake Elberta link by
 * hand on 2026-12-18: "Year-round, All years", points open checklists.
 */

import type { RegionBox } from "$lib/geo";

/** The same box shape as a region's stored bounds (0047). */
export type MapBox = RegionBox;

/** About 1.5 km around a hotspot: the hotspot and its immediate area. */
export const HOTSPOT_MAP_KM = 1.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
// Three decimals (about 100 m), rounded outward so the box never shrinks.
const down = (v: number) => Math.floor(v * 1000) / 1000;
const up = (v: number) => Math.ceil(v * 1000) / 1000;

/**
 * The eBird map URL for a species on a box, or null when the box is unusable.
 * A box that wraps the antimeridian (minLon > maxLon, legal for a region,
 * none on prod 2026-12-18) opens on the full longitude span rather than
 * guessing how eBird reads a wrapped box.
 */
export function ebirdMapHref(speciesCode: string, box: MapBox | null): string | null {
  if (!box || !speciesCode) return null;
  const { minLat, maxLat } = box;
  let { minLon, maxLon } = box;
  if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite) || minLat > maxLat) return null;
  if (minLon > maxLon) [minLon, maxLon] = [-180, 180];
  const p = new URLSearchParams({
    yr: "all",
    "env.minX": String(down(clamp(minLon, -180, 180))),
    "env.minY": String(down(clamp(minLat, -90, 90))),
    "env.maxX": String(up(clamp(maxLon, -180, 180))),
    "env.maxY": String(up(clamp(maxLat, -90, 90))),
  });
  return `https://ebird.org/map/${encodeURIComponent(speciesCode)}?${p}`;
}
