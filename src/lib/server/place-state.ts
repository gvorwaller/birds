/**
 * Which state (eBird first-level region) a place is in (td-84291f).
 *
 * Forecast's rule ("Where in Florida", majorityRegionCode): the state that a
 * strict majority of the hotspots within `km` of the place are in. A tie, a
 * mere plurality, or no hotspot with a saved state within reach is unknown,
 * never a guess. Reads only saved data: hotspot states are kept by the
 * official coordinate writer (0109), so a page load makes no eBird call.
 */
import { query } from "$lib/db";
import { boxAround } from "$server/external-sources/near";
import { getRegion } from "$server/regions";

export type PlaceState =
  /** hasData: the state's own eBird frequency data is loaded, so "recorded
   * in <state>" can be answered (all 3,110 states with presence data, prod
   * 2026-12-17). */
  | { kind: "state"; code: string; name: string; hasData: boolean }
  | { kind: "unknown" };

const EARTH_KM = 6371;

/** The strict-majority code among counted hotspots, else null. */
export function strictMajority(counts: readonly { code: string; n: number }[]): string | null {
  const total = counts.reduce((a, c) => a + c.n, 0);
  for (const c of counts) if (c.n * 2 > total) return c.code;
  return null;
}

// $1 lat, $2 lon, $3..$6 the box, $7 km. The box goes first so the GiST index
// on the point of hotspots with a state does the cut (0109); the haversine
// trims the box to the circle.
const NEAR_STATES = `
  WITH b AS MATERIALIZED (
    SELECT subnational1_code AS code, lat, lng FROM ebird_locations
     WHERE point(lng, lat) <@ box(point($4, $3), point($6, $5))
       AND subnational1_code IS NOT NULL)
  SELECT code, count(*)::int AS n FROM b
   WHERE 2 * ${EARTH_KM} * asin(sqrt(power(sin(radians(lat - $1) / 2), 2)
           + cos(radians($1)) * cos(radians(lat)) * power(sin(radians(lng - $2) / 2), 2))) <= $7
   GROUP BY code`;

export async function stateForPoint(lat: number, lon: number, km: number): Promise<PlaceState> {
  if (![lat, lon, km].every(Number.isFinite) || km <= 0) return { kind: "unknown" };
  const box = boxAround(lat, lon, km);
  const near = await query<{ code: string; n: number }>(NEAR_STATES, [
    lat,
    lon,
    box.minLat,
    box.minLon,
    box.maxLat,
    box.maxLon,
    km,
  ]);
  const code = strictMajority(near.rows);
  if (!code) return { kind: "unknown" };
  // A code the regions table does not know has no name to show: unknown.
  const region = await getRegion(code);
  if (!region || region.level !== "subnational1") return { kind: "unknown" };
  const loaded = await query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM frequency_fetch WHERE loc_code = $1 AND loc_kind = 'region') AS ok`,
    [code],
  );
  return { kind: "state", code, name: region.name, hasData: loaded.rows[0]?.ok === true };
}
