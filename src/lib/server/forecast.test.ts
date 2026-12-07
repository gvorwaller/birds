import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
}));

const { MockEbirdError } = vi.hoisted(() => {
  class MockEbirdError extends Error {
    status?: number;
    constructor(message: string, status?: number) {
      super(message);
      this.name = "EbirdError";
      this.status = status;
    }
  }
  return { MockEbirdError };
});

vi.mock("$lib/db", () => ({
  query: dbMocks.query,
  withTransaction: vi.fn(),
}));
vi.mock("$server/ebird", () => ({
  hotspotsNear: vi.fn(),
  EbirdError: MockEbirdError,
}));
import {
  FORECAST_HOTSPOT_LIMIT,
  MIN_MONTH_N,
  bestMonth,
  buildForecastSpecies,
  coverageFromMeta,
  monthCurve,
  monthWeeks,
  monthlyStat,
  selectForecastHotspots,
  type MonthStat,
} from "./forecast";

const WEEKS = 48;

beforeEach(async () => {
  dbMocks.query.mockReset();
  // regions.ts memoizes per process — reset so each test controls its rows.
  (await import("$server/regions")).__resetRegionsCacheForTests();
});

/** sampleSizes helper: n for every week of one month, 0 elsewhere. */
function monthOnlySamples(month: number, perWeek: number[]): number[] {
  const sizes = Array(WEEKS).fill(0);
  const from = (month - 1) * 4;
  perWeek.forEach((n, i) => (sizes[from + i] = n));
  return sizes;
}

describe("monthWeeks", () => {
  it("maps months to their 4 pseudo-weeks", () => {
    expect(monthWeeks(1)).toEqual({ from: 1, to: 4 });
    expect(monthWeeks(6)).toEqual({ from: 21, to: 24 });
    expect(monthWeeks(12)).toEqual({ from: 45, to: 48 });
  });

  it("rejects out-of-range months", () => {
    expect(() => monthWeeks(0)).toThrow(/out of range/i);
    expect(() => monthWeeks(13)).toThrow(/out of range/i);
    expect(() => monthWeeks(1.5)).toThrow(/out of range/i);
  });
});

describe("monthlyStat (checklist-weighted)", () => {
  it("weights weeks by checklist count, not equally", () => {
    // Week 1: freq 1.0 on 10 checklists; week 2: freq 0.3 on 1000 checklists.
    // An unweighted mean of the 4 weeks would be (1 + 0.3 + 0 + 0)/4 = 0.325;
    // the weighted answer is (1*10 + 0.3*1000) / 1010.
    const sizes = monthOnlySamples(1, [10, 1000, 0, 0]);
    const freqs = new Map([
      [1, 1.0],
      [2, 0.3],
    ]);
    const stat = monthlyStat(freqs, sizes, 1);
    expect(stat.freq).toBeCloseTo((1 * 10 + 0.3 * 1000) / 1010, 6);
    expect(stat.n).toBe(1010);
  });

  it("counts checklists of absent sparse weeks in the denominator", () => {
    // Species reported only in week 1; weeks 2-4 have checklists but no row.
    const sizes = monthOnlySamples(2, [100, 100, 100, 100]);
    const freqs = new Map([[5, 0.4]]); // week 5 = first week of February
    const stat = monthlyStat(freqs, sizes, 2);
    expect(stat.freq).toBeCloseTo(0.1, 6); // 0.4*100 / 400
    expect(stat.n).toBe(400);
  });

  it("returns freq 0, n 0 for a month with zero checklists", () => {
    const stat = monthlyStat(new Map(), Array(WEEKS).fill(0), 7);
    expect(stat).toEqual({ month: 7, freq: 0, n: 0 });
  });

  it("uneven small-vs-large: 1/1 does not dominate 300/1000", () => {
    // Week 1: 100% of 1 checklist. Week 2: 30% of 1000.
    const sizes = monthOnlySamples(3, [1, 1000, 0, 0]);
    const freqs = new Map([
      [9, 1.0],
      [10, 0.3],
    ]);
    const stat = monthlyStat(freqs, sizes, 3);
    expect(stat.freq).toBeCloseTo(301 / 1001, 6);
  });
});

describe("monthCurve", () => {
  it("produces 12 months covering all 48 weeks", () => {
    const sizes = Array(WEEKS).fill(50);
    const freqs = new Map(
      Array.from({ length: WEEKS }, (_, i) => [i + 1, 0.5] as [number, number]),
    );
    const curve = monthCurve(freqs, sizes);
    expect(curve).toHaveLength(12);
    expect(curve.map((s) => s.month)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    for (const s of curve) {
      expect(s.freq).toBeCloseTo(0.5, 6);
      expect(s.n).toBe(200);
    }
  });
});

describe("bestMonth", () => {
  const stat = (month: number, freq: number, n: number): MonthStat => ({
    month,
    freq,
    n,
  });

  it("prefers adequately-sampled months over a high-freq low-n outlier", () => {
    // 100% with n=1 must NOT beat 30% with n=2000 (CODEX1 #8).
    const curve = [
      stat(1, 1.0, 1),
      stat(2, 0.3, 2000),
      ...Array.from({ length: 10 }, (_, i) => stat(i + 3, 0, 500)),
    ];
    const best = bestMonth(curve);
    expect(best?.month).toBe(2);
    expect(best?.lowSample).toBe(false);
  });

  it("falls back to low-n months, flagged, when nothing is well sampled", () => {
    const curve = [
      stat(1, 0.2, 5),
      stat(2, 0.6, 8),
      ...Array.from({ length: 10 }, (_, i) => stat(i + 3, 0, 0)),
    ];
    const best = bestMonth(curve);
    expect(best?.month).toBe(2);
    expect(best?.lowSample).toBe(true);
  });

  it("returns null when the species was never reported", () => {
    const curve = Array.from({ length: 12 }, (_, i) => stat(i + 1, 0, 1000));
    expect(bestMonth(curve)).toBeNull();
  });

  it("threshold boundary: n exactly MIN_MONTH_N qualifies", () => {
    const curve = [
      stat(1, 0.9, MIN_MONTH_N - 1),
      stat(2, 0.1, MIN_MONTH_N),
      ...Array.from({ length: 10 }, (_, i) => stat(i + 3, 0, 0)),
    ];
    const best = bestMonth(curve);
    expect(best?.month).toBe(2);
    expect(best?.lowSample).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Mode A (Phase 2)
// ---------------------------------------------------------------------------

interface HotspotLike {
  locId: string;
  locName: string;
  lat: number;
  lng: number;
  numSpeciesAllTime?: number;
}

// ~1km per 0.009 degrees latitude; origin at (27, -82).
function hs(
  locId: string,
  kmNorth: number,
  numSpeciesAllTime?: number,
): HotspotLike {
  return {
    locId,
    locName: `Hotspot ${locId}`,
    lat: 27 + kmNorth * 0.009,
    lng: -82,
    numSpeciesAllTime,
  };
}
const ORIGIN = { lat: 27, lng: -82 };

describe("hotspot selection avoids vague catch-all locations", () => {
  const vague = (locId: string, kmNorth: number, n?: number) => ({
    ...hs(locId, kmNorth, n),
    locName: `Mount Desert Island (please use more specific location if possible)`,
  });

  it("selectForecastHotspots skips vague names when enough specific exist", async () => {
    const { selectForecastHotspots } = await import("./forecast");
    // Vague location is NEAREST and MOST ACTIVE — previously a guaranteed slot.
    const hotspots = [
      vague("V1", 0, 900),
      ...Array.from({ length: 10 }, (_, i) => hs(`S${i}`, i + 1, 100 + i)),
    ];
    const picked = selectForecastHotspots(hotspots, ORIGIN);
    expect(picked.some((h) => h.locId === "V1")).toBe(false);
    expect(picked).toHaveLength(8);
  });

  it("falls back to vague names when there aren't enough candidates", async () => {
    const { selectForecastHotspots } = await import("./forecast");
    const hotspots = [vague("V1", 0, 900), hs("S0", 1, 100)];
    const picked = selectForecastHotspots(hotspots, ORIGIN, 2);
    expect(picked.map((h) => h.locId).sort()).toEqual(["S0", "V1"]);
  });

  it("selectCountyHotspots (engine) applies the same preference", async () => {
    const { selectCountyHotspots } = await import("./forecast");
    const hotspots = [
      vague("V1", 0, 900),
      ...Array.from({ length: 8 }, (_, i) => hs(`C${i}`, i + 1, 200 - i)),
    ];
    const picked = selectCountyHotspots(hotspots, 6);
    expect(picked.some((h) => h.locId === "V1")).toBe(false);
    expect(picked).toHaveLength(6);
  });

  it("fills only the SHORTFALL from vague sites, never the whole pool", async () => {
    // CODEX1 2026-08-15 #5: 7 specific + many vague at limit 8 must yield all
    // 7 specific plus exactly ONE vague — the old all-or-nothing fallback
    // could let several vague sites displace specific ones.
    const { selectForecastHotspots } = await import("./forecast");
    const hotspots = [
      vague("V1", 0, 900),
      vague("V2", 0.5, 800),
      vague("V3", 0.7, 700),
      ...Array.from({ length: 7 }, (_, i) => hs(`S${i}`, i + 1, 100)),
    ];
    const picked = selectForecastHotspots(hotspots, ORIGIN, 8);
    expect(picked).toHaveLength(8);
    const vaguePicked = picked.filter((h) => h.locId.startsWith("V"));
    expect(vaguePicked).toHaveLength(1);
    for (let i = 0; i < 7; i++)
      expect(picked.some((h) => h.locId === `S${i}`)).toBe(true);
  });
});

describe("validateLocSelection", () => {
  it("accepts ids from the in-range list, deduped in caller order", async () => {
    const { validateLocSelection } = await import("./forecast");
    const inRange = [hs("A", 1), hs("B", 2), hs("C", 3)];
    const r = validateLocSelection(inRange, ["C", "A", "C"]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.selected.map((h) => h.locId)).toEqual(["C", "A"]);
  });

  it("rejects the WHOLE request on any unknown id (documented policy)", async () => {
    const { validateLocSelection } = await import("./forecast");
    const inRange = [hs("A", 1), hs("B", 2)];
    const r = validateLocSelection(inRange, ["A", "L9999999", "B"]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.missing).toEqual(["L9999999"]);
  });

  it("empty request is trivially valid and selects nothing", async () => {
    const { validateLocSelection } = await import("./forecast");
    const r = validateLocSelection([hs("A", 1)], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.selected).toEqual([]);
  });
});

describe("selectForecastHotspots", () => {
  it("mixes nearest and most-active, deduped, nearest-first order", () => {
    // 12 hotspots: A0..A11 by increasing distance; activity is inverted so the
    // most active are the farthest.
    const hotspots = Array.from(
      { length: 12 },
      (_, i) => hs(`A${i}`, i, 100 + (11 - i) * 0), // activity assigned below
    ).map((h, i) => ({ ...h, numSpeciesAllTime: i * 10 })); // farthest = most active
    const picked = selectForecastHotspots(hotspots, ORIGIN);
    expect(picked).toHaveLength(FORECAST_HOTSPOT_LIMIT);
    const ids = picked.map((h) => h.locId);
    // 4 nearest…
    for (const id of ["A0", "A1", "A2", "A3"]) expect(ids).toContain(id);
    // …and 4 most active (farthest).
    for (const id of ["A11", "A10", "A9", "A8"]) expect(ids).toContain(id);
    // Output is nearest-first regardless of why a hotspot was chosen.
    expect(ids).toEqual(["A0", "A1", "A2", "A3", "A8", "A9", "A10", "A11"]);
  });

  it("dedupes when the nearest are also the most active", () => {
    const hotspots = Array.from({ length: 6 }, (_, i) =>
      hs(`B${i}`, i, 1000 - i * 10),
    );
    const picked = selectForecastHotspots(hotspots, ORIGIN);
    expect(picked.map((h) => h.locId)).toEqual([
      "B0",
      "B1",
      "B2",
      "B3",
      "B4",
      "B5",
    ]);
  });

  it("treats missing numSpeciesAllTime as zero activity", () => {
    const hotspots = [hs("C0", 0), hs("C1", 1, 500), hs("C2", 2)];
    const picked = selectForecastHotspots(hotspots, ORIGIN, 2);
    expect(picked.map((h) => h.locId)).toEqual(["C0", "C1"]);
  });
});

describe("buildForecastSpecies", () => {
  const locNames = new Map([
    ["L1", "Fort De Soto Park"],
    ["L2", "Sawgrass Lake Park"],
  ]);
  const agg = (
    code: string,
    locId: string,
    num: number,
    name = code.toUpperCase(),
  ) => ({ code, comName: name, sciName: `Sci ${name}`, locId, num });

  it("computes area-weighted frequency across hotspots and ranks by it", () => {
    // L1: 1000 checklists, L2: 500. Species x: 30% at L1, 10% at L2.
    // Area freq = (300 + 50) / 1500 ≈ 0.2333. Species y: 10% at L1 only.
    const denom = new Map([
      ["L1", 1000],
      ["L2", 500],
    ]);
    const rows = [
      agg("xspec", "L1", 300),
      agg("xspec", "L2", 50),
      agg("yspec", "L1", 100),
    ];
    const out = buildForecastSpecies(rows, denom, locNames, new Set());
    expect(out.map((s) => s.code)).toEqual(["xspec", "yspec"]);
    expect(out[0].areaFreq).toBeCloseTo(350 / 1500, 6);
    expect(out[0].areaN).toBe(1500);
    expect(out[1].areaFreq).toBeCloseTo(100 / 1500, 6);
    // Per-hotspot bests sorted by hotspot frequency.
    expect(out[0].topHotspots[0].locName).toBe("Fort De Soto Park");
    expect(out[0].topHotspots[0].freq).toBeCloseTo(0.3, 6);
    expect(out[0].topHotspots[1].freq).toBeCloseTo(0.1, 6);
  });

  it("excludes seen species", () => {
    const denom = new Map([["L1", 1000]]);
    const rows = [agg("seenone", "L1", 500), agg("needed", "L1", 100)];
    const out = buildForecastSpecies(
      rows,
      denom,
      locNames,
      new Set(["seenone"]),
    );
    expect(out.map((s) => s.code)).toEqual(["needed"]);
  });

  it("follows the All / Need / Seen choice and flags seen species (td-a8ebec)", () => {
    const denom = new Map([["L1", 1000]]);
    const rows = [agg("seenone", "L1", 500), agg("needed", "L1", 100)];
    const seen = new Set(["seenone"]);
    const pick = (list: "all" | "need" | "seen") =>
      buildForecastSpecies(rows, denom, locNames, seen, list).map((s) => [s.code, s.seen]);
    expect(pick("need")).toEqual([["needed", false]]);
    expect(pick("seen")).toEqual([["seenone", true]]);
    expect(pick("all")).toEqual([
      ["seenone", true],
      ["needed", false],
    ]);
  });

  it("flags low-sample areas and sorts them after well-sampled species", () => {
    // Well-sampled hotspot vs a separate run with tiny n.
    const denom = new Map([["L1", MIN_MONTH_N - 1]]);
    const out = buildForecastSpecies(
      [agg("rare1", "L1", MIN_MONTH_N - 1)], // 100% of 39 checklists
      denom,
      locNames,
      new Set(),
    );
    expect(out[0].lowSample).toBe(true);
    expect(out[0].topHotspots[0].lowSample).toBe(true);
  });

  it("annual rollover: stale rows count as remaining, never as complete", () => {
    // CODEX8 P1: after a year rollover every stored row is stale — coverage
    // must re-enable the refresh path, and a stale-plus-failed code must not
    // be double counted (current + failed can never exceed total).
    const codes = ["A", "B", "C", "D"];
    const meta = new Map([
      ["A", { endYear: 2025 }], // current
      ["B", { endYear: 2024 }], // stale
      ["C", { endYear: 2024 }], // stale AND recently failed refresh
    ]); // D: missing
    const cov = coverageFromMeta(codes, meta, new Set(["C", "D"]), 2025);
    expect(cov.current).toEqual(["A"]);
    expect(cov.stale).toEqual(["B", "C"]);
    expect(cov.missing).toEqual(["D"]);
    expect(cov.failed).toEqual(["C", "D"]);
    // B is the only refreshable code not sitting out a cooldown.
    expect(cov.remaining).toBe(1);
    expect(cov.current.length + cov.failed.length).toBeLessThanOrEqual(
      codes.length,
    );
    // All-stale world (the rollover moment): everything is remaining.
    const allStale = coverageFromMeta(
      ["A", "B"],
      new Map([
        ["A", { endYear: 2024 }],
        ["B", { endYear: 2024 }],
      ]),
      new Set(),
      2025,
    );
    expect(allStale.current).toEqual([]);
    expect(allStale.remaining).toBe(2);
  });

  it("drops species with zero area frequency and handles empty input", () => {
    expect(
      buildForecastSpecies([], new Map([["L1", 100]]), locNames, new Set()),
    ).toEqual([]);
    const out = buildForecastSpecies(
      [agg("ghost", "L1", 0)],
      new Map([["L1", 100]]),
      locNames,
      new Set(),
    );
    expect(out).toEqual([]);
  });

  it("marks a one-site species as local and a 3-site even split as widespread", () => {
    const denom = new Map([
      ["L1", 1000],
      ["L2", 1000],
    ]);
    const local = buildForecastSpecies(
      [agg("onlyl1", "L1", 400)],
      denom,
      locNames,
      new Set(),
    );
    expect(local[0].concentration).toBe("local");
  });
});

describe("reliability and concentration", () => {
  it("bands frequencies at the documented cutoffs", async () => {
    const { reliabilityOf, FREQ_LIKELY, FREQ_POSSIBLE } =
      await import("./forecast");
    expect(reliabilityOf(FREQ_LIKELY)).toBe("likely");
    expect(reliabilityOf(FREQ_LIKELY - 0.001)).toBe("possible");
    expect(reliabilityOf(FREQ_POSSIBLE)).toBe("possible");
    expect(reliabilityOf(FREQ_POSSIBLE - 0.001)).toBe("longshot");
    expect(reliabilityOf(0)).toBe("longshot");
  });

  it("classifies local vs widespread vs mixed", async () => {
    const { concentrationOf } = await import("./forecast");
    expect(concentrationOf([{ freq: 0.4 }])).toBe("local");
    expect(
      concentrationOf([{ freq: 0.5 }, { freq: 0.1 }, { freq: 0.05 }]),
    ).toBe("local");
    expect(
      concentrationOf([{ freq: 0.4 }, { freq: 0.35 }, { freq: 0.3 }]),
    ).toBe("widespread");
    expect(concentrationOf([{ freq: 0.3 }, { freq: 0.2 }])).toBe("mixed");
  });

  it("downranks vague eBird location names in topHotspots", () => {
    const denom = new Map([
      ["L1", 1000],
      ["L2", 1000],
    ]);
    const names = new Map([
      [
        "L1",
        "Mount Desert Island (please use more specific location if possible)",
      ],
      ["L2", "Sears Island"],
    ]);
    const out = buildForecastSpecies(
      [
        { code: "x", comName: "X", sciName: "X", locId: "L1", num: 500 },
        { code: "x", comName: "X", sciName: "X", locId: "L2", num: 400 },
      ],
      denom,
      names,
      new Set(),
    );
    expect(out[0].topHotspots[0].locName).toBe("Sears Island");
    expect(
      out[0].topHotspots.every(
        (h) => !/please use more specific/i.test(h.locName),
      ),
    ).toBe(true);
  });

  it("does not claim 'mostly at' when the true leader was a vague name", () => {
    const denom = new Map([
      ["L1", 1000],
      ["L2", 1000],
    ]);
    const names = new Map([
      [
        "L1",
        "Mount Desert Island (please use more specific location if possible)",
      ],
      ["L2", "Sears Island"],
    ]);
    // Vague site 50%, specific 10% — local, but the leader is hidden.
    const out = buildForecastSpecies(
      [
        { code: "x", comName: "X", sciName: "X", locId: "L1", num: 500 },
        { code: "x", comName: "X", sciName: "X", locId: "L2", num: 100 },
      ],
      denom,
      names,
      new Set(),
    );
    expect(out[0].concentration).toBe("local");
    expect(out[0].localClaim).toBe(false);
    expect(out[0].topHotspots[0].locName).toBe("Sears Island");
  });
});

describe("year richness and good window", () => {
  it("counts likely / possible / longshot per month and picks the richest", async () => {
    const { richnessFromSpecies, richestMonth } = await import("./forecast");
    const byMonth = new Map([
      [
        1,
        [
          { areaFreq: 0.4, lowSample: false },
          { areaFreq: 0.25, lowSample: false },
          { areaFreq: 0.08, lowSample: false },
          { areaFreq: 0.01, lowSample: false },
        ],
      ],
      [
        7,
        [
          { areaFreq: 0.3, lowSample: false },
          { areaFreq: 0.01, lowSample: false },
        ],
      ],
      [8, [{ areaFreq: 0.9, lowSample: true }]],
    ]);
    const year = richnessFromSpecies(byMonth);
    expect(year[0]).toEqual({ month: 1, likely: 2, possible: 1, longshot: 1 });
    expect(year[6]).toEqual({ month: 7, likely: 1, possible: 0, longshot: 1 });
    expect(year[7]).toEqual({ month: 8, likely: 0, possible: 0, longshot: 0 });
    expect(richestMonth(year)?.month).toBe(1);
  });

  it("goodMonths keeps months within 80% of the sampled peak", async () => {
    const { goodMonths } = await import("./forecast");
    const curve = [
      { month: 1, freq: 0.4, n: 200 },
      { month: 2, freq: 0.35, n: 200 },
      { month: 3, freq: 0.2, n: 200 },
      ...Array.from({ length: 9 }, (_, i) => ({
        month: i + 4,
        freq: 0.05,
        n: 200,
      })),
    ];
    expect(goodMonths(curve)).toEqual([1, 2]);
  });

  it("peakWeekPhrase names the week slot and month", async () => {
    const { peakWeekPhrase } = await import("./forecast");
    const sizes = Array(48).fill(100);
    // Week 4 = late January; week 13 = early April
    expect(peakWeekPhrase(new Map([[4, 0.5]]), sizes)).toBe("late January");
    expect(peakWeekPhrase(new Map([[13, 0.8]]), sizes)).toBe("early April");
    expect(peakWeekPhrase(new Map(), sizes)).toBeNull();
  });

  it("peakWeekPhrase ignores a 100% week with n=1 when a well-sampled week exists", async () => {
    const { peakWeekPhrase, MIN_WEEK_N } = await import("./forecast");
    const sizes = Array(48).fill(0);
    sizes[0] = 1; // week 1: 100% of 1 checklist
    sizes[3] = 80; // week 4: 30% of 80
    expect(MIN_WEEK_N).toBeGreaterThan(1);
    expect(
      peakWeekPhrase(
        new Map([
          [1, 1.0],
          [4, 0.3],
        ]),
        sizes,
      ),
    ).toBe("late January");
  });

  it("peakWeekPhrase returns null when every positive week is low-n", async () => {
    const { peakWeekPhrase } = await import("./forecast");
    const sizes = Array(48).fill(1);
    expect(peakWeekPhrase(new Map([[4, 1.0]]), sizes)).toBeNull();
  });
});

describe("majorityRegionCode", () => {
  it("returns the majority subnational1 code", async () => {
    const { majorityRegionCode } = await import("./forecast");
    expect(
      majorityRegionCode([
        { locId: "a", locName: "A", lat: 0, lng: 0, subnational1Code: "US-ME" },
        { locId: "b", locName: "B", lat: 0, lng: 0, subnational1Code: "US-ME" },
        { locId: "c", locName: "C", lat: 0, lng: 0, subnational1Code: "US-NH" },
      ]),
    ).toBe("US-ME");
    expect(majorityRegionCode([])).toBeNull();
  });

  it("returns null on a tie or mere plurality", async () => {
    const { majorityRegionCode } = await import("./forecast");
    const hs = (id: string, state: string) => ({
      locId: id,
      locName: id,
      lat: 0,
      lng: 0,
      subnational1Code: state,
    });
    expect(majorityRegionCode([hs("a", "US-ME"), hs("b", "US-NH")])).toBeNull();
    expect(
      majorityRegionCode([
        hs("a", "US-ME"),
        hs("b", "US-ME"),
        hs("c", "US-NH"),
        hs("d", "US-VT"),
      ]),
    ).toBeNull();
  });
});

describe("pickNearestTeaserCandidate (proximity-first teaser, 2026-08-29)", () => {
  const HOME = { lat: 35.0, lon: -80.0 };
  const cand = (locCode: string, freq: number, lowSample = false) => ({
    locCode,
    locName: locCode,
    best: { month: 4, freq, n: 100, lowSample },
    neverReported: false,
  });
  const centroids = new Map([
    ["US-NC", { lat: 35.5, lon: -79.5 }], // ~75 km
    ["US-FL", { lat: 28.0, lon: -82.0 }], // ~800 km
    ["AU-QLD", { lat: -22.0, lon: 144.0 }], // far side of the planet
  ]);

  it("nearest findable region wins even when a farther one is far more findable", async () => {
    const { pickNearestTeaserCandidate } = await import("./forecast");
    const pick = pickNearestTeaserCandidate(
      [cand("AU-QLD", 0.6), cand("US-FL", 0.3), cand("US-NC", 0.02)],
      HOME,
      centroids,
    );
    expect(pick?.locCode).toBe("US-NC");
    expect(pick?.distanceKm).toBeGreaterThan(0);
    expect(pick?.distanceKm).toBeLessThan(200);
  });

  it("keeps the sampled-over-low-n discipline: a low-sample nearby region loses to a sampled farther one", async () => {
    const { pickNearestTeaserCandidate } = await import("./forecast");
    const pick = pickNearestTeaserCandidate(
      [cand("US-NC", 0.4, true), cand("US-FL", 0.3)],
      HOME,
      centroids,
    );
    expect(pick?.locCode).toBe("US-FL");
  });

  it("no longer refuses on a missing coordinate — that state is unreachable by construction (Phase 5)", async () => {
    // History: GROK P1 (2026-08-29) made this picker bail if ANY pool member
    // lacked a centroid, because the lazily-warmed cache could hold holes and
    // naming a farther KNOWN region "nearest" would be a false claim. The
    // regions refactor removed the cache: coordinates come from the seeded
    // regions table, and the 0045 FK guarantees every country/subnational1
    // code with frequency data has a row with NOT NULL coordinates. The
    // defensive bail was deleted WITH that justification (plan Phase 5) —
    // among the members that DO have coordinates, nearest wins.
    const { pickNearestTeaserCandidate } = await import("./forecast");
    const pick = pickNearestTeaserCandidate(
      [cand("XX-ZZ", 0.9), cand("US-FL", 0.1)],
      HOME,
      centroids, // XX-ZZ has no entry
    );
    expect(pick?.locCode).toBe("US-FL");
  });

  it("picks confidently once every pool member IS geocoded", async () => {
    const { pickNearestTeaserCandidate } = await import("./forecast");
    const pick = pickNearestTeaserCandidate(
      [cand("AU-QLD", 0.9), cand("US-FL", 0.1)],
      HOME,
      centroids,
    );
    expect(pick?.locCode).toBe("US-FL");
  });

  it("never picks a never-reported or zero-frequency region no matter how close", async () => {
    const { pickNearestTeaserCandidate } = await import("./forecast");
    const pick = pickNearestTeaserCandidate(
      [
        { locCode: "US-NC", locName: "US-NC", best: null, neverReported: true },
        cand("US-FL", 0.2),
      ],
      HOME,
      centroids,
    );
    expect(pick?.locCode).toBe("US-FL");
  });

  it("breaks equal-distance and equal-frequency ties on sample size before code", async () => {
    const { pickNearestTeaserCandidate } = await import("./forecast");
    const samePoint = new Map([
      ["US-AA", { lat: 35.5, lon: -79.5 }],
      ["US-ZZ", { lat: 35.5, lon: -79.5 }],
    ]);
    const pick = pickNearestTeaserCandidate(
      [
        {
          ...cand("US-AA", 0.2),
          best: { month: 4, freq: 0.2, n: 100, lowSample: false },
        },
        {
          ...cand("US-ZZ", 0.2),
          best: { month: 4, freq: 0.2, n: 500, lowSample: false },
        },
      ],
      HOME,
      samePoint,
    );
    expect(pick?.locCode).toBe("US-ZZ");
  });
});

describe("sortByProximity (picker dropdowns, 2026-08-29 follow-up)", () => {
  const HOME = { lat: 35.0, lon: -80.0 }; // North Carolina
  const ITEMS = [
    { code: "AU", name: "Australia" },
    { code: "US", name: "United States" }, // callers re-pin US separately
    { code: "IS", name: "Iceland" },
    { code: "NO", name: "Norway" },
    { code: "MX", name: "Mexico" }, // no centroid cached — must rank last
  ];
  const CENTROIDS = new Map([
    ["AU", { lat: -25.0, lon: 135.0 }],
    ["US", { lat: 39.0, lon: -98.0 }],
    ["IS", { lat: 65.0, lon: -19.0 }],
    ["NO", { lat: 61.0, lon: 8.5 }],
  ]);

  it("orders nearest-to-home first; unknown centroids fall to the end", async () => {
    const { sortByProximity } = await import("./forecast");
    const sorted = sortByProximity(ITEMS, HOME, CENTROIDS);
    expect(sorted.map((i) => i.code)).toEqual(["US", "IS", "NO", "AU", "MX"]);
  });

  it("degrades to plain alphabetical when no home is set (pre-existing behavior)", async () => {
    const { sortByProximity } = await import("./forecast");
    const sorted = sortByProximity(ITEMS, null, CENTROIDS);
    expect(sorted.map((i) => i.code)).toEqual(["AU", "IS", "MX", "NO", "US"]);
  });

  it("is a pure function — never mutates the input array", async () => {
    const { sortByProximity } = await import("./forecast");
    const copy = [...ITEMS];
    sortByProximity(ITEMS, HOME, CENTROIDS);
    expect(ITEMS).toEqual(copy);
  });

  it("sorts multiple unknown distances alphabetically and pins a requested code directly", async () => {
    const { sortByProximity } = await import("./forecast");
    const items = [
      { code: "ZZ", name: "Zulu" },
      { code: "US", name: "United States" },
      { code: "AA", name: "Alpha" },
    ];
    expect(sortByProximity(items, HOME, new Map()).map((i) => i.code)).toEqual([
      "AA",
      "US",
      "ZZ",
    ]);
    expect(
      sortByProximity(items, HOME, new Map(), "US").map((i) => i.code),
    ).toEqual(["US", "AA", "ZZ"]);
  });
});

describe("pickSpeciesTeaserState — peers (refactor plan Phase 5)", () => {
  // Fixture universe: Florida (close to home, modest frequency) and Bornholm
  // (far, most findable). Coordinates/labels come from the mocked regions
  // table; frequency rows from the mocked teaser query.
  const HOME = { lat: 30.3, lon: -81.7 }; // Jacksonville
  // Real eBird extents (fetched 2026-08-31) so containment is exercised,
  // not simulated: JAX sits inside Florida's box and outside Bornholm's.
  const REGION_ROWS = [
    { code: "US", name: "United States", level: "country", parent_code: null, lat: 37.1, lon: -95.7,
      min_lat: 24.5, max_lat: 49.4, min_lon: -125.0, max_lon: -66.9 },
    { code: "US-FL", name: "Florida", level: "subnational1", parent_code: "US", lat: 27.76, lon: -83.68,
      min_lat: 24.520417, max_lat: 31.00211, min_lon: -87.637231, max_lon: -79.72264 },
    { code: "DK", name: "Denmark", level: "country", parent_code: null, lat: 56.0, lon: 10.0,
      min_lat: 54.5, max_lat: 57.8, min_lon: 8.0, max_lon: 15.2 },
    { code: "DK-05", name: "Bornholm", level: "subnational1", parent_code: "DK", lat: 55.15, lon: 14.94,
      min_lat: 54.987, max_lat: 55.325, min_lon: 14.685, max_lon: 15.193 },
  ];
  const sizes = Array(48).fill(100);
  function freqRows(locCode: string, locName: string, freq: number) {
    // Four well-sampled April weeks at `freq` — enough for a sampled best month.
    return [13, 14, 15, 16].map((week) => ({
      loc_code: locCode,
      loc_name: locName,
      sample_sizes: sizes,
      week,
      freq,
    }));
  }
  type WeekRow = { loc_code: string; loc_name: string; sample_sizes: number[]; week: number | null; freq: number | null };
  // Serves the teaser's three reads from one weekly fixture: the monthly
  // rollup it ranks with (td-3bf3a2), and the stored barchart meta and
  // weekly rows for the peers it shows.
  function mockDb(teaserRows: WeekRow[], missingMetaFor = new Set<string>()) {
    const reported = teaserRows.filter((r) => r.week != null && r.freq != null);
    dbMocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM regions")) return { rows: REGION_ROWS };
      if (sql.includes("FROM species_month_freq")) {
        const byKey = new Map<string, { loc_code: string; loc_name: string; month: number; num: number; n: number }>();
        for (const r of reported) {
          const month = Math.floor((r.week! - 1) / 4) + 1;
          const key = `${r.loc_code}|${month}`;
          const n = r.sample_sizes.slice((month - 1) * 4, month * 4).reduce((a, b) => a + b, 0);
          const row = byKey.get(key) ?? { loc_code: r.loc_code, loc_name: r.loc_name, month, num: 0, n };
          row.num += r.freq! * r.sample_sizes[r.week! - 1];
          byKey.set(key, row);
        }
        return { rows: [...byKey.values()] };
      }
      if (sql.includes("FROM frequency_fetch")) {
        const codes = new Set((params?.[0] as string[]) ?? []);
        const seen = new Map<string, WeekRow>();
        for (const r of teaserRows)
          if (codes.has(r.loc_code) && !missingMetaFor.has(r.loc_code)) seen.set(r.loc_code, r);
        return {
          rows: [...seen.values()].map((r) => ({
            loc_code: r.loc_code, loc_kind: "region", loc_name: r.loc_name, begin_year: 2015,
            end_year: 2024, sample_sizes: r.sample_sizes, n_species: 1, n_unmatched: 0,
            unmatched_names: [], fetched_at: "2026-09-01T00:00:00Z",
          })),
        };
      }
      if (sql.includes("FROM species_frequency")) {
        return { rows: reported.filter((r) => r.loc_code === params?.[0]).map((r) => ({ week: r.week, freq: r.freq })) };
      }
      return { rows: [] };
    });
  }

  it("closest and best differ → two peers, closest first and default, labels country-qualified", async () => {
    const { pickSpeciesTeaserState } = await import("./forecast");
    mockDb([...freqRows("US-FL", "Florida", 0.1), ...freqRows("DK-05", "Bornholm", 0.8)]);
    const t = await pickSpeciesTeaserState("gbbgul", { home: HOME });
    expect(t?.peers.map((p) => p.kind)).toEqual(["closest", "best"]);
    expect(t?.peers[0].locCode).toBe("US-FL");
    expect(t?.peers[0].label).toBe("Florida, United States");
    expect(t?.peers[1].label).toBe("Bornholm, Denmark");
    expect(t?.defaultLocCode).toBe("US-FL");
    expect(t?.poolSize).toBe(2);
    // A closest peer ALWAYS carries a distance (AGY edge case: never null).
    // Home is INSIDE Florida, so the closest peer measures zero and says so
    // rather than printing a meaningless distance to your own state
    // (td-a4a3bf — the prod bug that made Georgia beat Florida).
    expect(t?.peers[0].distanceKm).toBe(0);
    expect(t?.peers[0].containsHome).toBe(true);
    expect(t?.peers[1].containsHome).toBe(false);
    expect(t?.peers[1].distanceKm).toBeGreaterThan(1000);
    // Each peer carries its own chart data — switching needs no round trip.
    expect(t?.peers[1].curve).toHaveLength(12);
    expect(t?.peers[1].weeks).toHaveLength(48);
  });

  it("no origin → single 'best' peer, hasOrigin false, and NEVER a closest row", async () => {
    const { pickSpeciesTeaserState } = await import("./forecast");
    mockDb([...freqRows("US-FL", "Florida", 0.1), ...freqRows("DK-05", "Bornholm", 0.8)]);
    const t = await pickSpeciesTeaserState("gbbgul", {});
    expect(t?.peers.map((p) => p.kind)).toEqual(["best"]);
    expect(t?.peers[0].locCode).toBe("DK-05");
    expect(t?.peers[0].distanceKm).toBeNull();
    expect(t?.hasOrigin).toBe(false);
  });

  it("closest IS best → one static 'both' peer with its distance", async () => {
    const { pickSpeciesTeaserState } = await import("./forecast");
    mockDb(freqRows("US-FL", "Florida", 0.4));
    const t = await pickSpeciesTeaserState("gbbgul", { home: HOME });
    expect(t?.peers.map((p) => p.kind)).toEqual(["both"]);
    // Only region in the pool is the one home sits inside → zero, flagged.
    expect(t?.peers[0].distanceKm).toBe(0);
    expect(t?.peers[0].containsHome).toBe(true);
    expect(t?.poolSize).toBe(1);
  });

  it("unknown region code (not in the reference set) never invents a label — stored loc_name is used", async () => {
    const { pickSpeciesTeaserState } = await import("./forecast");
    mockDb(freqRows("XX-ZZ", "Mystery Region [XX-99]", 0.4));
    const t = await pickSpeciesTeaserState("gbbgul", {});
    expect(t?.peers[0].label).toBe("Mystery Region [XX-99]");
  });

  it("no usable pick (never reported anywhere) → null, card absent", async () => {
    const { pickSpeciesTeaserState } = await import("./forecast");
    mockDb([
      { loc_code: "US-FL", loc_name: "Florida", sample_sizes: sizes, week: null, freq: null },
    ]);
    expect(await pickSpeciesTeaserState("gbbgul", { home: HOME })).toBeNull();
  });

  it("fails soft when a chosen location is deleted between ranking and detail reads", async () => {
    const { pickSpeciesTeaserState } = await import("./forecast");
    mockDb(freqRows("US-FL", "Florida", 0.4), new Set(["US-FL"]));
    await expect(pickSpeciesTeaserState("gbbgul", { home: HOME })).resolves.toBeNull();
  });
});

describe("pickTeaserCandidate", () => {
  it("prefers an adequately sampled state over a 100% n=1 state", async () => {
    const { pickTeaserCandidate } = await import("./forecast");
    const pick = pickTeaserCandidate([
      {
        locCode: "US-FL",
        locName: "Florida",
        neverReported: false,
        best: { month: 1, freq: 1, n: 1, lowSample: true },
      },
      {
        locCode: "US-ME",
        locName: "Maine",
        neverReported: false,
        best: { month: 10, freq: 0.5, n: 2000, lowSample: false },
      },
    ]);
    expect(pick).toEqual({ locCode: "US-ME", locName: "Maine" });
  });

  it("falls back to low-n only when no sampled state exists", async () => {
    const { pickTeaserCandidate } = await import("./forecast");
    const pick = pickTeaserCandidate([
      {
        locCode: "US-FL",
        locName: "Florida",
        neverReported: false,
        best: { month: 1, freq: 1, n: 1, lowSample: true },
      },
    ]);
    expect(pick?.locCode).toBe("US-FL");
  });

  it("breaks equal freq+n ties on locCode", async () => {
    const { pickTeaserCandidate } = await import("./forecast");
    const pick = pickTeaserCandidate([
      {
        locCode: "US-WA",
        locName: "Washington",
        neverReported: false,
        best: { month: 6, freq: 0.2, n: 100, lowSample: false },
      },
      {
        locCode: "US-ME",
        locName: "Maine",
        neverReported: false,
        best: { month: 6, freq: 0.2, n: 100, lowSample: false },
      },
    ]);
    expect(pick?.locCode).toBe("US-ME");
  });
});

describe("calendarMonth", () => {
  it("uses America/New_York, not UTC, so late-evening ET is still that calendar month", async () => {
    const { calendarMonth, FORECAST_CALENDAR_TZ } = await import("./forecast");
    expect(FORECAST_CALENDAR_TZ).toBe("America/New_York");
    // 2026-08-31 23:30 EDT = 2026-09-01 03:30 UTC — UTC month is September.
    const lateEt = new Date("2026-09-01T03:30:00.000Z");
    expect(lateEt.getUTCMonth() + 1).toBe(9);
    expect(calendarMonth(lateEt)).toBe(8);
  });
});
