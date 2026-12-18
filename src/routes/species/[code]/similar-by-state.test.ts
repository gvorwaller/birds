// td-84291f: the Similar species card groups look-alikes by the page's state.
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import SimilarSpeciesCard, { type SimilarArea, type SimilarSpeciesRow } from "$components/SimilarSpeciesCard.svelte";

function row(code: string, recorded: boolean | null, rare = false): SimilarSpeciesRow {
  return { species_code: code, com_name: `Bird ${code}`, sci_name: "Avis", misid_count: 3, note: null, photo: null, seen: false, recorded, rare };
}
const FL: SimilarArea = { kind: "state", code: "US-FL", name: "Florida", hasData: true };
const rows = [row("stejay", false), row("flsjay", true), row("moublu", true, true), row("eurjay1", false)];
const card = (props: Record<string, unknown>) =>
  render(SimilarSpeciesCard, {
    props: { similar: rows, unresolved: [], inatStatus: "ok", backDays: 14, returnTo: "/species/blujay", nearHref: "/species/blujay#similar-species", allHref: "/species/blujay?similar=all#similar-species", ...props },
  }).body;
const between = (body: string, a: string, b: string) => body.slice(body.indexOf(a), body.indexOf(b));

describe("Similar species by state (td-84291f)", () => {
  it("near: recorded first in order, Rare labelled, the rest folded closed with a count", () => {
    const body = card({ area: FL, scope: "near", originLabel: null });
    expect(body).toContain(">Recorded in Florida</a>");
    expect(body).toMatch(/aria-current="true"[^>]*>Recorded in Florida/);
    expect(body).toContain("the state your home is in");
    expect(body).toMatch(/<a href="\/species\/blujay\?similar=all#similar-species"[^>]*data-sveltekit-noscroll[^>]*data-sveltekit-keepfocus[^>]*>Anywhere<\/a>/);
    const main = between(body, "Recorded in Florida</a>", "Not recorded in Florida (2)");
    expect(main.indexOf("Bird flsjay")).toBeLessThan(main.indexOf("Bird moublu"));
    expect(main).not.toContain("Bird stejay");
    expect(body.match(/Rare in Florida/g)).toHaveLength(1);
    expect(between(body, "Bird moublu", "Not recorded")).toContain("Rare in Florida");
    expect(body).toMatch(/<details class="not-recorded[^"]*"><summary[^>]*>Not recorded in Florida \(2\)<\/summary>/);
    const folded = body.slice(body.indexOf("Not recorded in Florida (2)"));
    expect(folded.indexOf("Bird stejay")).toBeLessThan(folded.indexOf("Bird eurjay1"));
  });

  it("names the searched place when the page came from one", () => {
    expect(card({ area: FL, scope: "near", originLabel: "Jacksonville" })).toContain("the state Jacksonville is in");
  });

  it("Anywhere: today's single list, no labels, no fold; the choice is still offered", () => {
    const body = card({ area: FL, scope: "all" });
    expect(body).toMatch(/aria-current="true"[^>]*>Anywhere/);
    expect(body).not.toContain("Rare in Florida");
    expect(body).not.toContain("Not recorded in");
    const order = ["stejay", "flsjay", "moublu", "eurjay1"].map((c) => body.indexOf(`Bird ${c}`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("when nothing is recorded in the state it says so and keeps the fold", () => {
    const body = render(SimilarSpeciesCard, {
      props: { similar: [row("stejay", false)], unresolved: [], inatStatus: "ok", backDays: 14, returnTo: "/x", area: FL },
    }).body;
    expect(body).toContain("None of these look-alikes has been recorded in Florida.");
    expect(body).toContain("Not recorded in Florida (1)");
  });

  it("no place, couldn't tell, or no data for the state: the full list with one honest line and no choice", () => {
    for (const [area, line] of [
      [null, "Set a home location</a> to see which of these are recorded"],
      [{ kind: "unknown" }, "Couldn’t tell which state this place is in, so all similar species are shown."],
      [{ kind: "state", code: "XX-Y", name: "Yland", hasData: false }, "No eBird data is loaded for Yland, so all similar species are shown."],
    ] as const) {
      const body = card({ area });
      expect(body).toContain(line);
      expect(body).not.toContain("area-toggle");
      expect(body).not.toContain("Not recorded in");
      for (const c of ["stejay", "flsjay", "moublu", "eurjay1"]) expect(body).toContain(`Bird ${c}`);
    }
  });
});

describe("similarScopeHref", () => {
  it("changes only `similar`, keeps the place and the way back, lands on the card", async () => {
    const { similarScopeHref } = await import("$lib/species-context");
    const url = new URL("https://x/species/blujay?back=14&lat=30.33&lng=-81.66&dist=25&loc=Jacksonville&returnTo=%2Fhome#top");
    expect(similarScopeHref(url, "all")).toBe(
      "/species/blujay?back=14&lat=30.33&lng=-81.66&dist=25&loc=Jacksonville&returnTo=%2Fhome&similar=all#similar-species",
    );
    const all = new URL(`https://x${similarScopeHref(url, "all")}`);
    expect(similarScopeHref(all, "near")).toBe(
      "/species/blujay?back=14&lat=30.33&lng=-81.66&dist=25&loc=Jacksonville&returnTo=%2Fhome#similar-species",
    );
    expect(similarScopeHref(new URL("https://x/species/blujay"), "near")).toBe("/species/blujay#similar-species");
  });
});
