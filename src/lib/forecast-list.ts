/**
 * Forecast "What can I see?" list choice (td-a8ebec): All, Need or Seen.
 *
 * Client-safe and pure. Like Home's lens, an absent value means Need, so a
 * bare /forecast URL shows the needs forecast it always has, and Need is
 * written as no parameter (one canonical URL per view). Unlike Home, the
 * loader does read `list`: the choice decides which species the stored
 * frequency rows are read for, and the month grid and county ranking follow
 * it. Anything but one exact `all` / `need` / `seen` means Need.
 */
import { GUIDE_LISTS, GUIDE_LIST_LABEL, type GuideList } from "$lib/guide-list";

export type ForecastList = GuideList;
export const FORECAST_LISTS = GUIDE_LISTS;
export const FORECAST_LIST_LABEL = GUIDE_LIST_LABEL;

/** What each choice shows, for the pill's title. The count is every species
 * reported this month in the loaded data, long shots and small samples too. */
export const FORECAST_LIST_MEANING: Record<ForecastList, string> = {
  all: "Every species reported this month in the loaded hotspots",
  need: "Species reported this month that are not on the life list this page displays",
  seen: "Species reported this month that are on the life list this page displays",
};

/** The species noun in counts and headings ("12 likely needed species"). */
export const FORECAST_LIST_NOUN: Record<ForecastList, string> = {
  all: "species",
  need: "needed species",
  seen: "seen species",
};

/** "for your needs" / "for all species" / "for species you've seen". */
export const FORECAST_LIST_FOR: Record<ForecastList, string> = {
  all: "for all species",
  need: "for your needs",
  seen: "for species you've seen",
};

export function parseForecastList(raw: string | null | undefined): ForecastList {
  return raw === "all" || raw === "seen" ? raw : "need";
}

/** The current Forecast URL with this choice selected; every other parameter is kept. */
export function forecastListHref(url: URL, list: ForecastList): string {
  const params = new URLSearchParams(url.searchParams);
  if (list === "need") params.delete("list");
  else params.set("list", list);
  const search = params.toString();
  return `${url.pathname}${search ? `?${search}` : ""}`;
}

/** Whether a species belongs to this choice. */
export function inForecastList(list: ForecastList, seen: boolean): boolean {
  return list === "all" || (list === "seen") === seen;
}
