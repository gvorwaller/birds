import { describe, expect, it } from "vitest";
import { hasIdentityParam, restoreDecision } from "./forecast-restore";

describe("restoreDecision (td-671082)", () => {
  const SAVED = "place=St.+Petersburg%2C+FL&month=8";

  it("bare arrival with a saved search → restore with the saved params", () => {
    expect(restoreDecision("", SAVED)).toEqual({ restore: true, target: SAVED });
  });

  it("month-only arrival restores, with the CURRENT month merged over (GROK #5)", () => {
    const d = restoreDecision("month=12", SAVED);
    expect(d.restore).toBe(true);
    if (d.restore) {
      const sp = new URLSearchParams(d.target);
      expect(sp.get("month")).toBe("12");
      expect(sp.get("place")).toBe("St. Petersburg, FL");
    }
  });

  it("dist-only arrival restores with dist merged", () => {
    const d = restoreDecision("dist=25", SAVED);
    expect(d.restore).toBe(true);
    if (d.restore) {
      expect(new URLSearchParams(d.target).get("dist")).toBe("25");
    }
  });

  it("identity in the current url → NO restore (the loop guard property)", () => {
    expect(restoreDecision("place=Bangor%2C+ME", SAVED).restore).toBe(false);
    expect(restoreDecision("lat=27.7&lng=-82.6&loc=Pin", SAVED).restore).toBe(false);
    expect(restoreDecision("species=snakit&region=US-FL", SAVED).restore).toBe(false);
    expect(restoreDecision("country=JP&month=10", "region=US-CA&country=US").restore).toBe(false);
  });

  it("explicit clear wins: PRESENT-but-empty identity keys block the restore (CODEX1 #8)", () => {
    expect(restoreDecision("place=&dist=40", SAVED).restore).toBe(false);
    expect(restoreDecision("q=", SAVED).restore).toBe(false);
  });

  it("no saved identity VALUE → no restore (an empty saved place restores nothing)", () => {
    expect(restoreDecision("", null).restore).toBe(false);
    expect(restoreDecision("", "").restore).toBe(false);
    expect(restoreDecision("", "place=&dist=40").restore).toBe(false);
    expect(restoreDecision("", "month=8&dist=25").restore).toBe(false);
  });

  it("hasIdentityParam: the post-goto verification predicate", () => {
    expect(hasIdentityParam("?place=X")).toBe(true);
    expect(hasIdentityParam("?place=")).toBe(true); // present counts — clear state
    expect(hasIdentityParam("?country=JP&month=10")).toBe(true);
    expect(hasIdentityParam("?month=8")).toBe(false);
    expect(hasIdentityParam("")).toBe(false);
  });

  it("remembers a country-only species forecast selection", () => {
    expect(restoreDecision("month=11", "country=MX&month=10")).toEqual({
      restore: true,
      target: "country=MX&month=11",
    });
  });
});

describe("restoreDecision keeps the arriving All / Need / Seen choice (td-a8ebec)", () => {
  const SAVED = "place=Portland&month=3&list=all";
  const target = (current: string) => {
    const d = restoreDecision(current, SAVED, "area");
    if (!d.restore) throw new Error("expected a restore");
    return new URLSearchParams(d.target);
  };

  it("a bare arrival is Need, whatever the saved search held", () => {
    const t = target("");
    expect(t.get("place")).toBe("Portland");
    expect(t.has("list")).toBe(false);
  });

  it("an explicit choice in the arriving URL wins over the saved one", () => {
    expect(target("list=seen").get("list")).toBe("seen");
    expect(target("list=all&month=5").get("list")).toBe("all");
    expect(target("list=need").has("list")).toBe(false);
  });

  it("an unrecognized arriving value means Need", () => {
    expect(target("list=ALL").has("list")).toBe(false);
  });

  it("the Species tab never gains a list", () => {
    const d = restoreDecision("list=seen", "species=osprey&region=US-FL", "species");
    expect(d.restore && new URLSearchParams(d.target).get("list")).toBe(null);
  });
});
