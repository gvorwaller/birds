/** Great-circle distance in km between two lat/lng points (haversine). */
export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function formatKm(km: number): string {
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

export type DistanceUnit = "mi" | "km";

export function formatMiles(km: number): string {
  const miles = km / MILES_TO_KM;
  return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles)} mi`;
}

export function formatDistance(km: number, unit: DistanceUnit = "mi"): string {
  return unit === "km" ? formatKm(km) : formatMiles(km);
}

export interface MapPlace {
  name?: string | null;
  lat?: number | null;
  lng?: number | null;
  lon?: number | null;
  place_id?: string | null;
  google_place_id?: string | null;
}

function hasCoords(p: MapPlace): p is MapPlace & { lat: number } {
  return (
    typeof p.lat === "number" &&
    (typeof p.lng === "number" || typeof p.lon === "number")
  );
}

function lngOf(p: MapPlace & { lat: number }): number {
  return (typeof p.lng === "number" ? p.lng : p.lon) as number;
}

function coordStr(p: MapPlace & { lat: number }): string {
  return `${p.lat},${lngOf(p)}`;
}

function providerPlaceId(p: MapPlace): string | null {
  return p.google_place_id ?? p.place_id ?? null;
}

function searchToken(p: MapPlace): string {
  return p.name || (hasCoords(p) ? coordStr(p) : "place");
}

/** Miles → kilometers. Used to convert UI radius input at the boundary. */
export const MILES_TO_KM = 1.609344;
export function milesToKm(mi: number): number {
  return mi * MILES_TO_KM;
}

/**
 * Greedy nearest-neighbor ordering of points starting from `origin`, by
 * great-circle distance. Deterministic (stable for equal distances via input
 * order). Pure — no side effects — so the query engine and tests can use it
 * without a DB or Directions API. Returns a new array; `items` is not mutated.
 */
export function nearestNeighborOrder<T extends { lat: number; lng: number }>(
  origin: { lat: number; lng: number },
  items: T[],
): T[] {
  const remaining = [...items];
  const ordered: T[] = [];
  let curLat = origin.lat;
  let curLng = origin.lng;
  while (remaining.length) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineKm(curLat, curLng, remaining[i].lat, remaining[i].lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const next = remaining.splice(bestIdx, 1)[0];
    ordered.push(next);
    curLat = next.lat;
    curLng = next.lng;
  }
  return ordered;
}

/**
 * Google Maps universal deep-links for a coordinate. On phones these open the
 * Google Maps app; on desktop, maps.google.com. We use raw lat,lng (not the
 * place name) so the pin lands exactly on the reported spot.
 */
export function mapsPlaceUrl(lat: number, lng: number): string;
export function mapsPlaceUrl(place: MapPlace): string;
export function mapsPlaceUrl(
  placeOrLat: MapPlace | number,
  maybeLng?: number,
): string {
  const p: MapPlace =
    typeof placeOrLat === "number"
      ? { lat: placeOrLat, lng: maybeLng }
      : placeOrLat;
  const base = "https://www.google.com/maps/search/?api=1";
  const placeId = providerPlaceId(p);
  if (placeId) {
    return `${base}&query=${encodeURIComponent(searchToken(p))}&query_place_id=${encodeURIComponent(placeId)}`;
  }
  if (hasCoords(p)) return `${base}&query=${encodeURIComponent(coordStr(p))}`;
  return `${base}&query=${encodeURIComponent(searchToken(p))}`;
}

/** Directions TO the coordinate; Google fills in "from" using the device's location. */
export function mapsDirectionsUrl(lat: number, lng: number): string;
export function mapsDirectionsUrl(place: MapPlace): string;
export function mapsDirectionsUrl(
  placeOrLat: MapPlace | number,
  maybeLng?: number,
): string {
  const p: MapPlace =
    typeof placeOrLat === "number"
      ? { lat: placeOrLat, lng: maybeLng }
      : placeOrLat;
  const base = "https://www.google.com/maps/dir/?api=1";
  const placeId = providerPlaceId(p);
  if (placeId) {
    return `${base}&destination=${encodeURIComponent(searchToken(p))}&destination_place_id=${encodeURIComponent(placeId)}`;
  }
  if (hasCoords(p))
    return `${base}&destination=${encodeURIComponent(coordStr(p))}`;
  return `${base}&destination=${encodeURIComponent(searchToken(p))}`;
}

/**
 * Multi-stop driving directions through every point in order, starting from
 * `origin` when given, else from the device's current location: all but the
 * last point become ordered waypoints, the last is the destination. Google's
 * universal URL preserves waypoint order (it does not re-optimize), so pass
 * coordinates already in trip order. Without an origin, one point returns the
 * single-destination URL; none returns ''. Keep the list small — Google's
 * cross-platform URL caps waypoints (≈9).
 */
export function mapsRouteUrl(
  points: Array<{ lat: number; lng: number }>,
  origin: { lat: number; lng: number } | null = null,
): string {
  if (points.length === 0) return "";
  if (points.length === 1 && !origin)
    return mapsDirectionsUrl(points[0].lat, points[0].lng);
  const dest = points[points.length - 1];
  const from = origin ? `&origin=${origin.lat},${origin.lng}` : "";
  const waypoints = points
    .slice(0, -1)
    .map((p) => `${p.lat},${p.lng}`)
    .join("|");
  return `https://www.google.com/maps/dir/?api=1${from}&destination=${dest.lat},${dest.lng}${waypoints ? `&waypoints=${waypoints}` : ""}&travelmode=driving`;
}

/**
 * A region's extent as eBird reports it (td-a4a3bf). All four edges or none.
 * `minLon > maxLon` is LEGAL and means the box crosses the antimeridian
 * (Fiji, Chukotka, the Aleutians) — callers must not "fix" it by swapping.
 */
export interface RegionBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/** Signed shortest angular difference a→b in degrees, in [-180, 180). */
function lonDelta(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

/** Width of the encoded longitude interval, following its stated wrap. */
function lonSpan(box: RegionBox): number {
  return box.minLon <= box.maxLon
    ? box.maxLon - box.minLon
    : 360 - (box.minLon - box.maxLon);
}

/**
 * A conventional [-180, 180] bounding box for an antimeridian region can be
 * almost 360° wide even when the region is not. That representation is not
 * usable for proximity: Alaska would otherwise contain nearly every
 * longitude from 51–71°N. A genuinely global polar extent (Antarctica) is
 * the one safe wide case.
 */
export function boxSupportsProximity(box: RegionBox): boolean {
  const span = lonSpan(box);
  const touchesPole = box.minLat <= -89.999 || box.maxLat >= 89.999;
  return span <= 180 || (touchesPole && span >= 359.999);
}

/** Is `lon` within the box's longitude span, honoring antimeridian wrap? */
function lonInBox(lon: number, box: RegionBox): boolean {
  if (
    (box.minLat <= -89.999 || box.maxLat >= 89.999) &&
    lonSpan(box) >= 359.999
  ) return true;
  return box.minLon <= box.maxLon
    ? lon >= box.minLon && lon <= box.maxLon
    : lon >= box.minLon || lon <= box.maxLon; // wrapped span
}

/**
 * Great-circle distance from a point to the NEAREST POINT OF a bounding box —
 * zero when the point is inside it.
 *
 * Why this exists (td-a4a3bf, measured on prod): ranking regions by centroid
 * distance made a Jacksonville home 191 mi from Georgia and 212 mi from
 * FLORIDA — the state it is actually in — because Florida's centroid sits far
 * down the peninsula. Distance-to-extent puts the region you are standing in
 * at zero, which is the answer a birder means by "closest".
 *
 * A bounding box is a coarse stand-in for a real boundary (boxes overlap for
 * irregular shapes), so this is a better heuristic, not containment truth.
 */
export function distanceToBoxKm(
  lat: number,
  lon: number,
  box: RegionBox,
): number {
  if (lat >= box.minLat && lat <= box.maxLat && lonInBox(lon, box)) return 0;

  const toMin = Math.abs(lonDelta(lon, box.minLon));
  const toMax = Math.abs(lonDelta(lon, box.maxLon));
  const nearestLon = lonInBox(lon, box)
    ? lon
    : toMin <= toMax
      ? box.minLon
      : box.maxLon;
  const candidates = [
    // On a parallel, the closest point keeps the query longitude when that
    // longitude is in the span; otherwise it is the nearer corner.
    { lat: box.minLat, lon: nearestLon },
    { lat: box.maxLat, lon: nearestLon },
  ];
  for (const edgeLon of [box.minLon, box.maxLon]) {
    // A meridian is a great circle. Its perpendicular foot is not generally
    // at the query latitude, so coordinate-wise clamping is wrong at high
    // latitude or large longitude separation.
    const phi = (lat * Math.PI) / 180;
    const delta = (lonDelta(lon, edgeLon) * Math.PI) / 180;
    const foot =
      (Math.atan2(Math.sin(phi), Math.cos(phi) * Math.cos(delta)) * 180) /
      Math.PI;
    candidates.push({
      lat: Math.min(Math.max(foot, box.minLat), box.maxLat),
      lon: edgeLon,
    });
  }
  return Math.min(
    ...candidates.map((p) => haversineKm(lat, lon, p.lat, p.lon)),
  );
}

/**
 * How far a region is from a point: to its extent when bounds are known,
 * else to its centroid. The fallback is deliberate — eBird has no usable box
 * for every code, and a missing box must degrade honestly rather than be
 * invented (cs.md).
 */
export function regionDistanceKm(
  lat: number,
  lon: number,
  region: { lat: number; lon: number; box?: RegionBox | null },
): number {
  if (region.box) {
    // An unsafe box is known-but-unplaceable, not "missing". Falling back to
    // its provider centroid is also unsafe: eBird reports ~0° longitude for
    // the same antimeridian regions. Infinity lets proximity pickers sort it
    // last or decline a closest pick instead of fabricating one.
    return boxSupportsProximity(region.box)
      ? distanceToBoxKm(lat, lon, region.box)
      : Infinity;
  }
  return haversineKm(lat, lon, region.lat, region.lon);
}

/** True when the point falls inside the region's known extent. */
export function isInsideRegion(
  lat: number,
  lon: number,
  box: RegionBox | null | undefined,
): boolean {
  if (!box) return false;
  if (!boxSupportsProximity(box)) return false;
  return lat >= box.minLat && lat <= box.maxLat && lonInBox(lon, box);
}

/**
 * A latitude/longitude box that contains the whole circle of `km` around the
 * point (CODEX1 td-46fff6 F2: the exact spherical extent, not dLat/cos(lat),
 * which falls short of the circle's widest longitude). A circle that reaches
 * a pole or crosses ±180° gets every longitude; the haversine cut that
 * follows trims the extra.
 */
export function boxAround(lat: number, lon: number, km: number) {
  const a = km / 6371;
  const dLat = (a * 180) / Math.PI;
  const phi = (lat * Math.PI) / 180;
  const full = { minLon: -180, maxLon: 180 };
  let lons = full;
  if (Math.abs(phi) + a < Math.PI / 2) {
    const dLon = (Math.asin(Math.min(Math.sin(a) / Math.cos(phi), 1)) * 180) / Math.PI;
    if (lon - dLon >= -180 && lon + dLon <= 180) lons = { minLon: lon - dLon, maxLon: lon + dLon };
  }
  return { minLat: Math.max(lat - dLat, -90), maxLat: Math.min(lat + dLat, 90), ...lons };
}
