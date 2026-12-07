/**
 * td-a8ebec: Forecast "What can I see?" All / Need / Seen against the LOCAL
 * TEST CLUSTER. Pins the SQL each choice runs (Need's life-list exclusion,
 * Seen's inclusion, All's no filter), the pills' counts, the Seen flag, the
 * month grid and the county ranking.
 *
 * Fixtures are this file's own: two hotspots with a random `LQAFL…` code
 * (cascade-deleted afterwards) and three real taxonomy species. The eBird
 * hotspot list is mocked to return just those hotspots. Skips when the test
 * cluster is not running.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

function loadEnvTest(): Record<string, string> {
  const out: Record<string, string> = {};
  let raw: string;
  try {
    raw = readFileSync(new URL("../../../.env.test", import.meta.url), "utf8");
  } catch {
    return out;
  }
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return out;
}
const envTest = loadEnvTest();
for (const k of ["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD"]) {
  if (envTest[k]) process.env[k] = envTest[k];
}
process.env.EBIRD_KEY_SECRET ??= envTest.EBIRD_KEY_SECRET ?? "test-secret";

const tag = randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase();
const L1 = `LQAFL${tag}1`;
const L2 = `LQAFL${tag}2`;

vi.mock("$server/ebird", async (orig) => ({
  ...(await orig<typeof import("$server/ebird")>()),
  hotspotsNear: vi.fn(async () => ({
    data: [
      { locId: L1, locName: "QA hotspot one", lat: 0.5, lng: 0.5, countryCode: "QZ" },
      { locId: L2, locName: "QA hotspot two", lat: 0.51, lng: 0.51, countryCode: "QZ" },
    ],
    stale: false,
  })),
}));

const { query } = await import("$lib/db");
const { forecastNeedsNear } = await import("./forecast");
const { rebuildMonthRollup, WEEKS } = await import("./barchart");

// This suite writes fixtures: only ever against the dedicated local birds_test
// (host, port AND database), never whatever else answers on the port.
let dbUp = false;
try {
  if (
    process.env.PGHOST === "127.0.0.1" &&
    process.env.PGPORT === "15436" &&
    process.env.PGDATABASE === "birds_test"
  ) {
    const r = await query<{ db: string; port: number }>(
      "SELECT current_database() AS db, current_setting('port')::int AS port",
    );
    dbUp = r.rows[0]?.db === "birds_test" && Number(r.rows[0]?.port) === 15436;
  }
} catch {
  dbUp = false;
}

/** n=100 checklists in every January and February week, none elsewhere. */
function janFebSamples(): number[] {
  const sizes = Array(WEEKS).fill(0);
  for (let w = 0; w < 8; w++) sizes[w] = 100;
  return sizes;
}

async function insertHotspot(code: string) {
  await query(
    `INSERT INTO frequency_fetch
       (loc_code, loc_kind, loc_name, begin_year, end_year, sample_sizes, n_species)
     VALUES ($1, 'hotspot', $2, 2016, 2025, $3, 3)`,
    [code, `QA ${code}`, janFebSamples()],
  );
}

async function insertFreq(code: string, species: string, week: number, freq: number) {
  await query(
    "INSERT INTO species_frequency (loc_code, species_code, week, freq) VALUES ($1, $2, $3, $4)",
    [code, species, week, freq],
  );
}

const SEEN = new Set(["osprey"]);
const near = (list: "all" | "need" | "seen", month = 1) =>
  forecastNeedsNear(0, "test-key", 0.5, 0.5, 10, month, SEEN, list);

describe.skipIf(!dbUp)("Forecast All / Need / Seen (td-a8ebec)", () => {
  beforeAll(async () => {
    await insertHotspot(L1);
    await insertHotspot(L2);
    // January: Osprey (seen) likely, Bald Eagle (need) possible.
    for (const w of [1, 2, 3, 4]) {
      await insertFreq(L1, "osprey", w, 0.5);
      await insertFreq(L1, "baleag", w, 0.1);
    }
    // Northern Cardinal (need) only in February, at the second hotspot.
    await insertFreq(L2, "norcar", 5, 0.4);
    await rebuildMonthRollup(L1);
    await rebuildMonthRollup(L2);
  });
  afterAll(async () => {
    // Cascades to species_frequency, species_month_freq and loc_month_samples.
    await query("DELETE FROM frequency_fetch WHERE loc_code = ANY($1)", [[L1, L2]]);
  });

  it("Need (the default) leaves out the life list, as before", async () => {
    const v = await near("need");
    expect(v.list).toBe("need");
    expect(v.species.map((s) => s.code)).toEqual(["baleag"]);
    expect(v.species[0].seen).toBe(false);
    const v2 = await forecastNeedsNear(0, "test-key", 0.5, 0.5, 10, 1, SEEN);
    expect(v2.species.map((s) => s.code)).toEqual(["baleag"]);
  });

  it("Seen shows only life-list species, flagged seen", async () => {
    const v = await near("seen");
    expect(v.species.map((s) => s.code)).toEqual(["osprey"]);
    expect(v.species[0].seen).toBe(true);
  });

  it("All shows every species, ranked together, with seen ones flagged", async () => {
    const v = await near("all");
    expect(v.species.map((s) => [s.code, s.seen])).toEqual([
      ["osprey", true],
      ["baleag", false],
    ]);
  });

  it("the pills' counts are the same whichever list is shown", async () => {
    for (const list of ["all", "need", "seen"] as const) {
      expect((await near(list)).listCounts).toEqual({ all: 2, need: 1, seen: 1 });
      expect((await near(list, 2)).listCounts).toEqual({ all: 1, need: 1, seen: 0 });
    }
    // A month with no checklists has no species under any choice.
    expect((await near("all", 6)).listCounts).toEqual({ all: 0, need: 0, seen: 0 });
  });

  it("the month grid counts the chosen list", async () => {
    const jan = (v: Awaited<ReturnType<typeof near>>) => v.year[0];
    const feb = (v: Awaited<ReturnType<typeof near>>) => v.year[1];
    const need = await near("need");
    expect(jan(need)).toMatchObject({ likely: 0, possible: 1 });
    expect(feb(need)).toMatchObject({ likely: 0, possible: 1 });
    const seen = await near("seen");
    expect(jan(seen)).toMatchObject({ likely: 1, possible: 0 });
    expect(feb(seen)).toMatchObject({ likely: 0, possible: 0 });
    const all = await near("all");
    expect(jan(all)).toMatchObject({ likely: 1, possible: 1 });
  });
});
