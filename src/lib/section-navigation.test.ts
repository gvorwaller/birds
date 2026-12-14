import { describe, expect, it } from "vitest";
import { openEnclosingDetails, sectionFocusTarget, sectionHref, shouldEnhanceSectionLink } from "./section-navigation";

describe("species section navigation", () => {
  it("replaces only the fragment while preserving every query parameter", () => {
    expect(
      sectionHref(
        "/species/margod",
        "?future=kept&returnTo=%2Fspecies%3Fq%3Dgodwit&window=30",
        "best-time",
      ),
    ).toBe(
      "/species/margod?future=kept&returnTo=%2Fspecies%3Fq%3Dgodwit&window=30#best-time",
    );
  });

  it("keeps modifier clicks as native links", () => {
    const normal = {
      button: 0,
      defaultPrevented: false,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(shouldEnhanceSectionLink(normal)).toBe(true);
    expect(shouldEnhanceSectionLink({ ...normal, metaKey: true })).toBe(false);
    expect(shouldEnhanceSectionLink({ ...normal, button: 1 })).toBe(false);
  });
});

describe("opening folded sections (td-aae2f6)", () => {
  // Minimal stand-ins for nested <details>: closest() walks up from the node.
  type Fake = { tagName: string; open?: boolean; parentElement: Fake | null; closest(sel: string): Fake | null };
  function node(tagName: string, parent: Fake | null, open = false): Fake {
    const n: Fake = {
      tagName,
      open,
      parentElement: parent,
      closest(sel) {
        for (let at: Fake | null = n; at; at = at.parentElement)
          if (sel === "details" && at.tagName === "DETAILS") return at;
        return null;
      },
    };
    return n;
  }

  it("opens every closed fold around the target, the target's own included", () => {
    const outer = node("DETAILS", null, false);
    const inner = node("DETAILS", node("DIV", outer), false);
    const target = node("H3", inner);
    expect(openEnclosingDetails(target as unknown as Element)).toBe(true);
    expect([outer.open, inner.open]).toEqual([true, true]);
    expect(openEnclosingDetails(inner as unknown as Element)).toBe(false);
  });

  it("does nothing for a target outside any fold, or none at all", () => {
    expect(openEnclosingDetails(node("P", node("DIV", null)) as unknown as Element)).toBe(false);
    expect(openEnclosingDetails(null)).toBe(false);
  });

  it("focuses a folding card's heading row, anything else itself", () => {
    const summary = { tagName: "SUMMARY" };
    const card = { tagName: "DETAILS", querySelector: () => summary };
    expect(sectionFocusTarget(card as unknown as HTMLElement)).toBe(summary);
    const heading = { tagName: "H2", querySelector: () => null };
    expect(sectionFocusTarget(heading as unknown as HTMLElement)).toBe(heading);
  });
});
