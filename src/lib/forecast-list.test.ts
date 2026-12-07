import { describe, expect, it } from "vitest";
import { forecastListHref, inForecastList, parseForecastList } from "./forecast-list";

describe("forecast list choice (td-a8ebec)", () => {
  it("defaults to Need and accepts only exact values", () => {
    expect(parseForecastList(null)).toBe("need");
    expect(parseForecastList("")).toBe("need");
    expect(parseForecastList("all")).toBe("all");
    expect(parseForecastList("seen")).toBe("seen");
    expect(parseForecastList("need")).toBe("need");
    expect(parseForecastList("ALL")).toBe("need");
    expect(parseForecastList(" seen")).toBe("need");
  });

  it("keeps every other parameter and writes Need as no parameter", () => {
    const url = new URL("https://x/forecast?place=Lake+Apopka&month=1&dist=50&list=seen");
    expect(forecastListHref(url, "all")).toBe("/forecast?place=Lake+Apopka&month=1&dist=50&list=all");
    expect(forecastListHref(url, "need")).toBe("/forecast?place=Lake+Apopka&month=1&dist=50");
    expect(forecastListHref(new URL("https://x/forecast"), "need")).toBe("/forecast");
  });

  it("puts a species in the right lists", () => {
    expect(inForecastList("all", true)).toBe(true);
    expect(inForecastList("all", false)).toBe(true);
    expect(inForecastList("need", false)).toBe(true);
    expect(inForecastList("need", true)).toBe(false);
    expect(inForecastList("seen", true)).toBe(true);
    expect(inForecastList("seen", false)).toBe(false);
  });
});
