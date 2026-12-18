/**
 * td-84291f: Similar species grouped by the state the page's place is in.
 *
 *  - stateForPoint: Forecast's strict-majority rule over saved hotspot states.
 *  - getSimilarSpecies(code, user, state): recorded / rare / not recorded.
 *
 * Shared birds_test: own fixtures only. A per-run fixture country QW with two
 * states (inserted as the owner role, deleted by exact code), L99… hotspot ids
 * in empty ocean (South Pacific; and either side of 180° near Fiji), per-run
 * species codes and a fixture user. No eBird or other provider calls.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import { env } from "$env/dynamic/private";
import { query } from "$lib/db";
import { rebuildBandRollup, storeFrequencies, WEEKS } from "./barchart";
import { __resetRegionsCacheForTests } from "./regions";
import { stateForPoint, strictMajority } from "./place-state";
import { getSimilarSpecies, RARE_PEAK } from "./species-enrichment";

const dbUp = await query("SELECT 1")
  .then(() => true)
  .catch(() => false);

const tag = randomUUID().replaceAll("-", "").slice(0, 3).toUpperCase();
const COUNTRY = "QW";
const STATE_A = `QW-A${tag.slice(0, 2)}`;
const STATE_B = `QW-B${tag.slice(0, 2)}`;
/** A well-formed code the regions table does not know. */
const UNKNOWN = `QV-${tag}`;
const base = 991_000_000_000 + randomInt(0, 9_000_000) * 1_000;
const locs: string[] = [];
const sp = (n: string) => `qws${n}${tag.toLowerCase()}`;
const FOCAL = sp("f");
const COMMON = sp("c");
const RARE = sp("r");
const ABSENT = sp("a");
const SPECIES = [FOCAL, COMMON, RARE, ABSENT];
let createdCountry = false;
let userId = 0;

async function withOwner(fn: (c: InstanceType<typeof pg.Client>) => Promise<void>) {
  const c = new pg.Client({
    host: env.PGHOST ?? "127.0.0.1",
    port: Number(env.PGPORT ?? 15436),
    database: env.PGDATABASE ?? "birds_test",
    user: env.MIGRATION_PGUSER ?? "birds_owner",
    password: env.MIGRATION_PGPASSWORD,
  });
  await c.connect();
  try {
    await fn(c);
  } finally {
    await c.end();
  }
}

/** An official hotspot with a saved state at (lat, lng). */
async function hotspot(lat: number, lng: number, state: string | null) {
  const id = `L${base + locs.length}`;
  locs.push(id);
  await query(
    `INSERT INTO ebird_locations (loc_id, loc_name, lat, lng, coord_source, coord_fetched_at, subnational1_code)
     VALUES ($1, 'State fixture', $2, $3, 'official', NOW(), $4)`,
    [id, lat, lng, state],
  );
}

/** ~km east of a point on its parallel. */
const east = (lat: number, lng: number, km: number) => lng + km / (111.32 * Math.cos((lat * Math.PI) / 180));

describe("strictMajority", () => {
  it("needs more than half; a tie or a plurality is no answer", () => {
    expect(strictMajority([{ code: "A", n: 3 }, { code: "B", n: 1 }])).toBe("A");
    expect(strictMajority([{ code: "A", n: 2 }, { code: "B", n: 2 }])).toBeNull();
    expect(strictMajority([{ code: "A", n: 2 }, { code: "B", n: 1 }, { code: "C", n: 2 }])).toBeNull();
    expect(strictMajority([])).toBeNull();
  });
});

describe.runIf(dbUp)("Similar species by state (td-84291f)", () => {
  beforeAll(async () => {
    if (env.PGHOST !== "127.0.0.1" || env.PGPORT !== "15436" || env.PGDATABASE !== "birds_test")
      throw Error("Requires dedicated birds_test");
    await withOwner(async (c) => {
      const made = await c.query(
        `INSERT INTO regions (code, name, level, parent_code, lat, lon, source_at)
         VALUES ($1, 'Fixture country', 'country', NULL, -45, -140, '2026-01-01')
         ON CONFLICT (code) DO NOTHING RETURNING code`,
        [COUNTRY],
      );
      createdCountry = made.rowCount === 1;
      for (const [code, name] of [
        [STATE_A, "Fixture Astate"],
        [STATE_B, "Fixture Bstate"],
      ])
        await c.query(
          `INSERT INTO regions (code, name, level, parent_code, lat, lon, source_at)
           VALUES ($1, $2, 'subnational1', $3, -45, -140, '2026-01-01')`,
          [code, name, COUNTRY],
        );
    });
    __resetRegionsCacheForTests();
    for (const code of SPECIES)
      await query(
        `INSERT INTO taxonomy_cache (species_code, com_name, sci_name, family, category)
         VALUES ($1, $2, $2, 'State fixture family', 'species')`,
        [code, `State fixture ${code}`],
      );
    userId = (
      await query<{ id: number }>(
        `INSERT INTO users (username, display_name, password_hash, role)
         VALUES ($1, 'State fixture', 'x', 'user') RETURNING id`,
        [`qws-${randomUUID().slice(0, 8)}`],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await query("DELETE FROM ebird_locations WHERE loc_id = ANY($1)", [locs]);
    await query("DELETE FROM species_similar_display WHERE species_code = $1", [FOCAL]);
    await query("DELETE FROM species_enrichment WHERE species_code = ANY($1)", [SPECIES]);
    await query("DELETE FROM photo_links WHERE photo_id = ANY($1)", [SPECIES.map((c) => `qwsphoto-${c}`)]);
    await query("DELETE FROM frequency_fetch WHERE loc_code = ANY($1)", [[STATE_A, STATE_B]]);
    // The country's band rollup references it: re-sync before the region goes.
    await rebuildBandRollup(COUNTRY);
    await query("DELETE FROM taxonomy_cache WHERE species_code = ANY($1)", [SPECIES]);
    if (userId) await query("DELETE FROM users WHERE id = $1", [userId]);
    await withOwner(async (c) => {
      await c.query("DELETE FROM regions WHERE code = ANY($1)", [[STATE_A, STATE_B]]);
      if (createdCountry) await c.query("DELETE FROM regions WHERE code = $1", [COUNTRY]);
    });
    __resetRegionsCacheForTests();
    const left = await query<{ n: number }>(
      `SELECT (SELECT count(*) FROM ebird_locations WHERE loc_id = ANY($1))
            + (SELECT count(*) FROM species_region_membership WHERE region_code = ANY($2))
            + (SELECT count(*) FROM taxonomy_cache WHERE species_code = ANY($3))
            + (SELECT count(*) FROM regions WHERE code = ANY($2)) AS n`,
      [locs, [STATE_A, STATE_B], SPECIES],
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });

  describe("stateForPoint", () => {
    const P = { lat: -45, lng: -140 };

    it("the state most hotspots within reach are in; hasData follows the state's own eBird data", async () => {
      await hotspot(P.lat, east(P.lat, P.lng, 2), STATE_A);
      await hotspot(P.lat, east(P.lat, P.lng, 5), STATE_A);
      await hotspot(P.lat, east(P.lat, P.lng, 8), STATE_B);
      // Out of reach (60 km) and stateless rows do not vote.
      await hotspot(P.lat, east(P.lat, P.lng, 60), STATE_B);
      await hotspot(P.lat, east(P.lat, P.lng, 61), STATE_B);
      await hotspot(P.lat, east(P.lat, P.lng, 3), null);
      expect(await stateForPoint(P.lat, P.lng, 50)).toEqual({
        kind: "state",
        code: STATE_A,
        name: "Fixture Astate",
        hasData: false,
      });
      // 80 km reaches the two far B hotspots: 2 A against 3 B.
      expect(await stateForPoint(P.lat, P.lng, 80)).toMatchObject({ kind: "state", code: STATE_B });
    });

    it("a tie, nothing in reach, a code the regions table lacks, or a bad point is unknown", async () => {
      const T = { lat: -46.5, lng: -141 };
      await hotspot(T.lat, east(T.lat, T.lng, 1), STATE_A);
      await hotspot(T.lat, east(T.lat, T.lng, 2), STATE_B);
      expect(await stateForPoint(T.lat, T.lng, 10)).toEqual({ kind: "unknown" });
      expect(await stateForPoint(-44, -143, 20)).toEqual({ kind: "unknown" });
      const U = { lat: -43.5, lng: -138.5 };
      await hotspot(U.lat, east(U.lat, U.lng, 1), UNKNOWN);
      expect(await stateForPoint(U.lat, U.lng, 10)).toEqual({ kind: "unknown" });
      expect(await stateForPoint(Number.NaN, 0, 10)).toEqual({ kind: "unknown" });
      expect(await stateForPoint(0, 0, 0)).toEqual({ kind: "unknown" });
    });

    it("counts hotspots across 180°", async () => {
      await hotspot(-17, -179.98, STATE_B);
      await hotspot(-17, -179.97, STATE_B);
      expect(await stateForPoint(-17, 179.98, 20)).toMatchObject({ kind: "state", code: STATE_B });
    });
  });

  describe("getSimilarSpecies with a state", () => {
    beforeAll(async () => {
      // STATE_A's own eBird data: COMMON at 20% in January, RARE at most just
      // under RARE_PEAK; ABSENT never.
      const sampleSizes = Array(WEEKS).fill(1000);
      const weeks = (f: (w: number) => number) => Array.from({ length: WEEKS }, (_, w) => f(w));
      await storeFrequencies({
        locCode: STATE_A,
        locKind: "region",
        locName: "Fixture Astate",
        beginYear: 2016,
        endYear: 2025,
        parsed: { sampleSizes, rows: [] },
        matched: {
          bySpecies: new Map([
            [COMMON, weeks((w) => (w < 4 ? 0.2 : 0.05))],
            [RARE, weeks((w) => (w === 10 ? RARE_PEAK * 3.6 : 0))],
          ]),
          unmatched: [],
          collisions: 0,
        },
      });
      for (const code of SPECIES)
        await query(`INSERT INTO species_enrichment (species_code, inat_similar_status) VALUES ($1, 'ok')`, [code]);
      // In scope: a gallery link puts a species in the enrichment universe.
      for (const code of SPECIES)
        await query(
          `INSERT INTO photo_links (photo_id, species_code, source_species, url, thumbnail, page_url, match_method)
           VALUES ($1, $2, 'T', 'https://x/p', 'https://x/t', 'https://x/pg', 'common_name')`,
          [`qwsphoto-${code}`, code],
        );
      for (const [pos, code] of [ABSENT, RARE, COMMON].entries())
        await query(
          `INSERT INTO species_similar_display
             (species_code, position, resolved_code, inat_taxon_id, inat_sci_name, inat_com_name, misid_count, origin, unresolved)
           VALUES ($1, $2, $3, NULL, $4, NULL, 5, 'forward', false)`,
          [FOCAL, pos, code, `Fixture ${code}`],
        );
    });

    it("says which partners are recorded in the state, and which only rarely; order is kept", async () => {
      const r = await getSimilarSpecies(FOCAL, userId, STATE_A);
      expect(r.similar.map((x) => [x.species_code, x.recorded, x.rare])).toEqual([
        [ABSENT, false, false],
        [RARE, true, true],
        [COMMON, true, false],
      ]);
      // The rare partner's busiest month is one week at 0.36% of a four-week
      // month's checklists: 0.09%, under 0.1%.
      const hasData = await stateForPoint(-45, -140, 50);
      expect(hasData).toMatchObject({ kind: "state", code: STATE_A, hasData: true });
    });

    it("without a state nothing is flagged, as before", async () => {
      const r = await getSimilarSpecies(FOCAL, userId);
      expect(r.similar.map((x) => [x.species_code, x.recorded, x.rare])).toEqual([
        [ABSENT, null, false],
        [RARE, null, false],
        [COMMON, null, false],
      ]);
    });

    it("a state with no data for a partner says not recorded", async () => {
      const r = await getSimilarSpecies(FOCAL, userId, STATE_B);
      expect(r.similar.every((x) => x.recorded === false && !x.rare)).toBe(true);
    });
  });
});
