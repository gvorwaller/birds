export const BACK_OPTIONS = [1, 7, 14, 30] as const;

export type BackOption = (typeof BACK_OPTIONS)[number];

export const DEFAULT_BACK_DAYS: BackOption = 7;
export const SPECIES_DEFAULT_BACK_DAYS: BackOption = 14;

export function parseBackDays(
  value: string | number | null | undefined,
  fallback: BackOption = DEFAULT_BACK_DAYS,
): BackOption {
  const n = typeof value === "number" ? value : Number(value);
  return BACK_OPTIONS.includes(n as BackOption) ? (n as BackOption) : fallback;
}

export function backOptionLabel(days: number): string {
  return days === 1 ? "Last 24 hours" : `Last ${days} days`;
}

export function windowPhrase(days: number): string {
  return days === 1 ? "last 24 hours" : `last ${days} days`;
}

/**
 * td-bb214e: the species card's "Latest reports" choice. "newest" (the
 * default, never written into a URL) lists the 10 newest stored reports;
 * a number lists the reports of that many days up to the load's coverage end.
 */
export const LATEST_WINDOW_DAYS = [14, 30, 60, 90] as const;
export type LatestWindowDays = (typeof LATEST_WINDOW_DAYS)[number];
export type LatestChoice = "newest" | LatestWindowDays;

/** Anything missing, "newest" or invalid is the default. */
export function parseLatestChoice(value: string | number | null | undefined): LatestChoice {
  // Only the four exact decimal values (CODEX1 code review F7: Number() would
  // also read "0x3c" or "6e1" as 60).
  if (typeof value === "number") return LATEST_WINDOW_DAYS.includes(value as LatestWindowDays) ? (value as LatestWindowDays) : "newest";
  const hit = LATEST_WINDOW_DAYS.find((d) => String(d) === value);
  return hit ?? "newest";
}

/** The URL value for a choice: null for the default, so links leave it out. */
export function latestParam(choice: LatestChoice): string | null {
  return choice === "newest" ? null : String(choice);
}

/** Writes the parsed choice into params: deletes `latest` for the default or an invalid value. */
export function normalizeLatestParam(params: URLSearchParams): URLSearchParams {
  const v = latestParam(parseLatestChoice(params.get("latest")));
  if (v === null) params.delete("latest");
  else params.set("latest", v);
  return params;
}

export function latestOptionLabel(choice: LatestChoice): string {
  return choice === "newest" ? "10 newest" : backOptionLabel(choice);
}
