/**
 * td-bc09b9: saving an eBird username and password checks them with eBird
 * first. A refusal saves nothing (the earlier sign-in stays) and says why;
 * eBird being unreachable saves anyway for the sync to retry. No database and
 * no network: both are stubs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [], rowCount: 1 })) }));
vi.mock("$lib/db", () => ({ query: db.query, withTransaction: vi.fn() }));
vi.mock("$server/crypto", () => ({
  encryptSecret: (v: string) => `enc-${v}`,
  decryptSecret: (v: string) => v.replace(/^enc-/, ""),
}));

const verify = vi.hoisted(() => vi.fn(async (_u: string, _p: string) => {}));
vi.mock("$server/ebird-account", async (orig) => ({
  ...(await orig<typeof import("$server/ebird-account")>()),
  verifyEbirdCredentials: verify,
  invalidateEbirdSession: vi.fn(),
}));

const { saveEbirdLogin, rejectedSaveMessage } = await import("./ebird-setup");
const { EbirdLoginError, EbirdUpstreamError } = await import("$server/ebird-account");

const SAYS = "That username / password does not match our records.";
const wroteCredentials = () =>
  db.query.mock.calls.some(([sql]) => String(sql).includes("login_username_enc = $2"));

beforeEach(() => {
  db.query.mockClear();
  verify.mockReset().mockResolvedValue(undefined);
});

describe("saveEbirdLogin checks with eBird before saving (td-bc09b9)", () => {
  it("saves a pair eBird accepts, trimming only the username", async () => {
    const r = await saveEbirdLogin(13, "  pjohnson ", " pw with spaces ");
    expect(verify).toHaveBeenCalledWith("pjohnson", " pw with spaces ");
    expect(r).toEqual({ ok: true, message: "eBird accepted your username and password. Saved (encrypted)." });
    expect(wroteCredentials()).toBe(true);
  });

  it("refuses a pair eBird rejects, saves nothing and passes on eBird's words", async () => {
    verify.mockRejectedValue(new EbirdLoginError("x", { rejected: true, ebirdSays: SAYS }));
    const r = await saveEbirdLogin(13, "Pjohnson", "wrong");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.status).toBe(400);
    expect(r.error).toBe(`eBird did not accept that username and password, so they were not saved. eBird says: “${SAYS}” Check them by signing in at ebird.org.`);
    expect(r.error).not.toContain("email");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("points out an email address used as the username", () => {
    expect(rejectedSaveMessage("pete@example.org", null)).toContain(
      "That looks like an email address: eBird signs in with a username, not an email.",
    );
  });

  it("still saves when eBird's sign-in can't be reached or has changed, and says it couldn't check", async () => {
    for (const err of [new EbirdUpstreamError("down", 503), new EbirdLoginError("no execution token")]) {
      db.query.mockClear();
      verify.mockRejectedValueOnce(err);
      const r = await saveEbirdLogin(13, "pjohnson", "pw");
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.message).toMatch(/could not be reached to check them just now/);
      expect(wroteCredentials()).toBe(true);
    }
  });

  it("asks for both fields before contacting eBird", async () => {
    const r = await saveEbirdLogin(13, "pjohnson", "");
    expect(r.ok).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });
});
