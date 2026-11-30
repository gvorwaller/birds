/**
 * The public surface of the app, pinned (td-8b959f follow-up). Everything
 * not listed here requires a session — accidentally widening a prefix is a
 * data leak, accidentally narrowing one breaks share links and health checks.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("$server/session", () => ({ validateSession: vi.fn(), SESSION_COOKIE_NAME: "s" }));
vi.mock("$server/access", () => ({ scopeOwnerId: vi.fn() }));
vi.mock("$env/dynamic/private", () => ({ env: {} }));

import { handle, isPublicPath } from "./hooks.server";

describe("isPublicPath", () => {
  it("share links are public by prefix — the token is the credential", () => {
    expect(isPublicPath("/share/trip/abc123")).toBe(true);
  });

  it("bare /share is NOT public (nothing lives there)", () => {
    expect(isPublicPath("/share")).toBe(false);
  });

  it("exact public paths unchanged", () => {
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/api/health")).toBe(true);
    expect(isPublicPath("/api/internal/trip-places")).toBe(true);
  });

  it("td-4acf1a: Privacy and the account-link pages are public, exactly", () => {
    for (const p of ["/privacy", "/join", "/invite"]) expect(isPublicPath(p), p).toBe(true);
    for (const p of ["/privacyx", "/join/abc", "/invite/abc", "/joins", "/welcome"]) expect(isPublicPath(p), p).toBe(false);
  });

  it("everything else stays private — including lookalikes", () => {
    for (const p of ["/", "/trips", "/trips/7", "/settings/appearance", "/loginx", "/api/healthz", "/sharex/y"]) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
});

it("lets a viewer set personal interest without allowing adjacent or owner mutations", async () => {
  for (const [path,method,expected] of [
    ['/api/special-interest','POST',200],
    ['/api/special-interest-extra','POST',403],
    ['/api/special-interest','DELETE',403],
    ['/settings?/save_api_key','POST',403],
    ['/trips?/create','POST',403],
  ] as const) {
    const url = new URL('http://localhost'+path);
    const resolve = vi.fn(async () => new Response('resolved'));
    const event = {url, request:new Request(url,{method}), locals:{user:{id:2,role:'viewer'},scopeId:1}, cookies:{get:()=>undefined}};
    const response = await handle({event,resolve} as unknown as Parameters<typeof handle>[0]);
    expect(response.status).toBe(expected);
    await response.text();
    expect(resolve).toHaveBeenCalledTimes(expected===200 ? 1:0);
  }
});

it("lets a viewer search and reset Home (their own remembered search) but nothing adjacent", async () => {
  for (const [path,method,expected] of [
    ['/?/search','POST',200],
    ['/?/reset','POST',200],
    ['/?/other&/search','POST',403],
    ['/?/delete','POST',403],
    ['/?/search','PUT',403],
    ['/trips?/search','POST',403],
    ['/settings?/reset','POST',403],
  ] as const) {
    const url = new URL('http://localhost'+path);
    const resolve = vi.fn(async () => new Response('resolved'));
    const event = {url, request:new Request(url,{method}), locals:{user:{id:2,role:'viewer'},scopeId:1}, cookies:{get:()=>undefined}};
    const response = await handle({event,resolve} as unknown as Parameters<typeof handle>[0]);
    expect(response.status, `${method} ${path}`).toBe(expected);
    await response.text();
    expect(resolve).toHaveBeenCalledTimes(expected===200 ? 1:0);
  }
});

it("lets a viewer check off a stop on a trip (td-40a1b5) but make no other trip change", async () => {
  for (const [path,method,expected] of [
    ['/trips/7?/set_visited','POST',200],
    ['/trips/7?/remove_stop','POST',403],
    ['/trips/7?/set_anchor','POST',403],
    ['/trips/7?/clear_anchor','POST',403],
    ['/trips/7?/move_stop&/set_visited','POST',403],
    ['/trips/7?/set_visited','PUT',403],
    ['/trips?/set_visited','POST',403],
    ['/trips/plan?/set_visited','POST',403],
    ['/trips/7/export?/set_visited','POST',403],
  ] as const) {
    const url = new URL('http://localhost'+path);
    const resolve = vi.fn(async () => new Response('resolved'));
    const event = {url, request:new Request(url,{method}), locals:{user:{id:2,role:'viewer'},scopeId:1}, cookies:{get:()=>undefined}};
    const response = await handle({event,resolve} as unknown as Parameters<typeof handle>[0]);
    expect(response.status, `${method} ${path}`).toBe(expected);
    await response.text();
    expect(resolve).toHaveBeenCalledTimes(expected===200 ? 1:0);
  }
});

it("a viewer may report its own page use, and nothing else under /api/activity (td-c8e6a3)", async () => {
  for (const [path, method, expected] of [
    ["/api/activity", "POST", 200],
    ["/api/activity", "DELETE", 403],
    ["/api/activity-x", "POST", 403],
  ] as const) {
    const url = new URL("http://localhost" + path);
    const resolve = vi.fn(async () => new Response("resolved"));
    const event = { url, request: new Request(url, { method }), locals: { user: { id: 2, role: "viewer" }, scopeId: 1 }, cookies: { get: () => undefined } };
    const response = await handle({ event, resolve } as unknown as Parameters<typeof handle>[0]);
    expect(response.status, `${method} ${path}`).toBe(expected);
    await response.text();
  }
});
