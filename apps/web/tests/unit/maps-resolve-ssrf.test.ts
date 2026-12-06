/**
 * Sibling of SEC-03: the Google Maps short-link resolver follows redirects
 * manually and only FETCHES Google hosts. A redirect to any other host
 * (internal address included) is returned unfetched.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/auth-helpers", () => ({
  requirePermission: vi.fn(async () => ({ ok: true, ctx: { tenantId: "t", userId: "u" } })),
}));

import { POST } from "@/app/api/attendance/locations/resolve/route";

const call = (url: string) =>
  POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ url }), headers: { "content-type": "application/json" } }));

afterEach(() => vi.unstubAllGlobals());

describe("maps short-link resolver", () => {
  it("does not fetch a redirect target outside Google", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3000/readyz" } }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await call("https://maps.app.goo.gl/abc");
    expect(await res.json()).toEqual({ resolvedUrl: "http://127.0.0.1:3000/readyz" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: "manual" });
  });

  it("follows Google-only redirects to the long URL", async () => {
    const long = "https://www.google.com/maps/place/@30.0444,31.2357,17z";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: long } }))
      .mockResolvedValueOnce(new Response("<html></html>", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await call("https://maps.app.goo.gl/abc");
    expect(await res.json()).toEqual({ resolvedUrl: long });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
