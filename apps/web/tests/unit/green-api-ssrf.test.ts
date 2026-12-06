/**
 * SEC-03 — Green API SSRF guards.
 *
 *   - validateGreenApiBaseUrl: only https Green API hosts, no IPs / encodings /
 *     userinfo / ports / paths / queries.
 *   - isPublicAddress: private, loopback, link-local, CGNAT, metadata, v6
 *     specials refused.
 *   - the connect-time lookup refuses DNS answers with any non-public address
 *     (rebinding) — exercised through the REAL https transport with a fake
 *     resolver, so the socket is never opened.
 *   - greenApiPost never returns upstream text; 3xx is an error.
 *   - the send / send-pdf / settings routes use all of the above.
 * No network: every resolver and transport is faked.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LookupAddress } from "node:dns";

const C = vi.hoisted(() => ({
  TENANT: "11111111-1111-4111-8111-111111111111",
  BRANCH: "33333333-3333-4333-8333-333333333333",
  USER: "22222222-2222-4222-8222-222222222222",
  TOKEN: "tok_abcdef0123456789",
}));

const creds = vi.hoisted(() => ({
  value: { enabled: true, instanceId: "7105000001", token: "", url: "", sendAsPdf: false },
}));

vi.mock("@/lib/api/auth-helpers", () => ({
  requireTenantWithBranch: vi.fn(async () => ({
    ok: true,
    ctx: { userId: C.USER, tenantId: C.TENANT, branchId: C.BRANCH, role: "owner", permissions: [], walls: [] },
  })),
  requirePermissionWithBranch: vi.fn(async () => ({
    ok: true,
    ctx: { userId: C.USER, tenantId: C.TENANT, branchId: C.BRANCH, role: "owner", permissions: [], walls: [] },
  })),
}));
vi.mock("@/lib/ratelimit", () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/repo/settings", () => ({
  TOKEN_PLACEHOLDER: "********",
  getShopSettings: vi.fn(),
  saveShopSettings: vi.fn(async () => undefined),
  getGreenApiCredentials: vi.fn(async () => ({ ...creds.value, token: C.TOKEN })),
}));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/pdfLogo", () => ({ tenantPdfLogo: vi.fn(async () => null) }));
vi.mock("@/lib/pdfReceipt", () => ({ generateReceiptPdf: vi.fn(async () => new Uint8Array([37, 80, 68, 70])) }));

import { isPublicAddress } from "@/lib/net/ip-policy";
import {
  __setGreenApiTransportForTests,
  greenApiPost,
  makeHttpsTransport,
  makeSafeLookup,
  validateGreenApiBaseUrl,
  type Transport,
} from "@/lib/whatsapp/green-api";
import { POST as sendPOST } from "@/app/api/whatsapp/send/route";
import { POST as sendPdfPOST } from "@/app/api/whatsapp/send-pdf/route";
import { PATCH as settingsPATCH } from "@/app/api/settings/route";
import { saveShopSettings } from "@/lib/repo/settings";

const INTERNAL_BODY = "INTERNAL-ONLY-BODY-7f3a";

// A well-formed receipt body (the routes validate its shape since the
// second-review PoC sweep; the renderer itself is mocked here).
const RECEIPT = { invoiceId: "INV-1", saleDate: "2026-01-01", lines: [{ productName: "x", quantity: 1, pricePerUnit: 1, subtotal: 1, lineDiscountAmount: 0 }], cartSubtotal: 1, orderDiscountAmount: 0, totalPrice: 1, shopName: "S", shopPhone: "0" };

describe("validateGreenApiBaseUrl", () => {
  it.each([
    ["", "https://api.green-api.com"],
    ["https://api.green-api.com", "https://api.green-api.com"],
    ["https://api.greenapi.com/", "https://api.greenapi.com"],
    ["https://7105.api.greenapi.com", "https://7105.api.greenapi.com"],
    ["  https://1103.API.GREEN-API.COM:443/ ", "https://1103.api.green-api.com"],
  ])("accepts %j", (input, base) => {
    expect(validateGreenApiBaseUrl(input)).toEqual({ ok: true, base });
  });

  it.each([
    "http://api.green-api.com", // not https
    "ftp://api.green-api.com",
    "file:///etc/passwd",
    "gopher://api.green-api.com",
    "https://127.0.0.1",
    "https://localhost",
    "https://[::1]",
    "https://[::ffff:127.0.0.1]",
    "https://0x7f.1", // hex encoding
    "https://2130706433", // decimal encoding
    "https://0177.0.0.1", // octal encoding
    "https://169.254.169.254",
    "https://10.0.0.5",
    "https://100.64.0.1",
    "https://api.green-api.com.evil.test",
    "https://evil.test/api.green-api.com",
    "https://7105.api.greenapi.com.attacker.io",
    "https://api.green-api.com@127.0.0.1",
    "https://user:pw@api.green-api.com",
    "https://api.green-api.com:8443",
    "https://api.green-api.com:80",
    "https://api.green-api.com/waInstance1/x",
    "https://api.green-api.com?",
    "https://api.green-api.com/#",
    "https://api.green-api.com.",
    "https://12345.api.greenapi.com", // 5-digit pool id is not a documented host
    "https://x.api.greenapi.com",
    "https://api.green-api.com\\@127.0.0.1",
    "https://api.green-\tapi.com",
    "not a url",
    "//api.green-api.com",
    "https://",
    "x".repeat(250),
  ])("rejects %j", (input) => {
    expect(validateGreenApiBaseUrl(input)).toEqual({ ok: false, code: "INVALID_GREEN_API_URL" });
  });
});

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1", "127.255.255.254", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "192.0.2.1", "::1", "::", "fe80::1", "fe80::1%en0", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1",
    "::ffff:7f00:1", "64:ff9b::7f00:1", "2001:db8::1", "2002:7f00:1::1", "2001:0:4136:e378::1", "ff02::1",
    "not-an-ip", "",
  ])("refuses %j", (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each(["8.8.8.8", "93.184.216.34", "172.32.0.1", "2a00:1450:4001:80b::200e", "2606:4700::1111"])(
    "allows %j",
    (ip) => expect(isPublicAddress(ip)).toBe(true),
  );
});

describe("connect-time lookup (DNS rebinding)", () => {
  const lookupWith = (addrs: LookupAddress[]) =>
    new Promise<{ err: unknown; res: unknown }>((resolve) => {
      makeSafeLookup(async () => addrs)("7105.api.greenapi.com", { all: true }, (err, res) =>
        resolve({ err, res }),
      );
    });

  it("refuses an answer with a private address", async () => {
    const r = await lookupWith([{ address: "127.0.0.1", family: 4 }]);
    expect((r.err as { code?: string })?.code).toBe("BLOCKED_DESTINATION");
  });

  it("refuses a mixed public/private answer rather than filtering it", async () => {
    const r = await lookupWith([
      { address: "93.184.216.34", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]);
    expect((r.err as { code?: string })?.code).toBe("BLOCKED_DESTINATION");
  });

  it("passes a public answer through unchanged (the address the socket connects to)", async () => {
    const addrs = [{ address: "93.184.216.34", family: 4 }];
    const r = await lookupWith(addrs);
    expect(r.err).toBeNull();
    expect(r.res).toEqual(addrs);
  });

  it("single-address form returns the vetted address", async () => {
    const got = await new Promise<unknown[]>((resolve) =>
      makeSafeLookup(async () => [{ address: "93.184.216.34", family: 4 }])("h", {}, (...a) => resolve(a)),
    );
    expect(got).toEqual([null, "93.184.216.34", 4]);
  });

  it("the real https transport never connects when DNS points inside (rebinding to 127.0.0.1)", async () => {
    let calls = 0;
    // First answer public, second private: each connection re-resolves
    // through the guard, so the private answer is the one that is refused.
    const resolver = vi.fn(async () => {
      calls++;
      return [{ address: calls === 1 ? "10.0.0.7" : "127.0.0.1", family: 4 }];
    });
    __setGreenApiTransportForTests(makeHttpsTransport(resolver));
    const r = await greenApiPost({
      baseUrl: "https://7105.api.greenapi.com",
      instanceId: "1",
      token: C.TOKEN,
      method: "sendMessage",
      body: new Uint8Array([123, 125]),
      contentType: "application/json",
      timeoutMs: 2000,
    });
    expect(r).toEqual({ ok: false, code: "BLOCKED_DESTINATION" });
    expect(resolver).toHaveBeenCalledWith("7105.api.greenapi.com");
  });
});

describe("greenApiPost — no reflection, no redirects", () => {
  let transport: ReturnType<typeof vi.fn<Transport>>;
  beforeEach(() => {
    transport = vi.fn<Transport>();
    __setGreenApiTransportForTests(transport);
  });
  afterEach(() => __setGreenApiTransportForTests(null));

  const call = (baseUrl: string) =>
    greenApiPost({
      baseUrl,
      instanceId: "7105000001",
      token: C.TOKEN,
      method: "sendMessage",
      body: new Uint8Array([123, 125]),
      contentType: "application/json",
    });

  it("sends to the vetted host and path, and returns only idMessage on success", async () => {
    transport.mockResolvedValue({ status: 200, body: JSON.stringify({ idMessage: "BAE5", secret: "x" }) });
    const r = await call("https://7105.api.greenapi.com");
    expect(r).toEqual({ ok: true, idMessage: "BAE5" });
    expect(transport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "7105.api.greenapi.com",
        path: `/waInstance7105000001/sendMessage/${C.TOKEN}`,
      }),
    );
  });

  it("uses the default host when no URL is stored", async () => {
    transport.mockResolvedValue({ status: 200, body: "{}" });
    await call("");
    expect(transport.mock.calls[0]![0].host).toBe("api.green-api.com");
  });

  it("refuses a stored internal URL before any transport call", async () => {
    const r = await call("http://127.0.0.1:3301/internal-admin?");
    expect(r).toEqual({ ok: false, code: "INVALID_GREEN_API_URL" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not reflect an upstream 500 body", async () => {
    transport.mockResolvedValue({ status: 500, body: INTERNAL_BODY });
    const r = await call("https://api.green-api.com");
    expect(r).toEqual({ ok: false, code: "UPSTREAM_ERROR", upstreamStatus: 500 });
    expect(JSON.stringify(r)).not.toContain(INTERNAL_BODY);
  });

  it("treats a redirect as an error and does not follow it", async () => {
    transport.mockResolvedValue({ status: 302, body: "" });
    const r = await call("https://api.green-api.com");
    expect(r).toEqual({ ok: false, code: "UPSTREAM_REDIRECT", upstreamStatus: 302 });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("maps a transport error to a code without its message", async () => {
    transport.mockRejectedValue(new Error(`connect ECONNREFUSED ${C.TOKEN}`));
    const r = await call("https://api.green-api.com");
    expect(r).toEqual({ ok: false, code: "NETWORK_ERROR" });
  });
});

describe("routes", () => {
  let transport: ReturnType<typeof vi.fn<Transport>>;
  beforeEach(() => {
    transport = vi.fn<Transport>();
    __setGreenApiTransportForTests(transport);
    creds.value.url = "";
    vi.mocked(saveShopSettings).mockClear();
  });
  afterEach(() => __setGreenApiTransportForTests(null));

  const post = (handler: (r: Request) => Promise<Response>, body: unknown) =>
    handler(
      new Request("http://localhost/x", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  it("send: an internal stored URL yields a safe code and no outbound request (audit PoC)", async () => {
    creds.value.url = "http://127.0.0.1:3301/internal-admin?";
    const res = await post(sendPOST, { phone: "01000000000", message: "x" });
    const j = await res.json();
    expect(res.status).toBe(502);
    expect(j).toMatchObject({ ok: false, code: "INVALID_GREEN_API_URL" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("send: an upstream 500 body is not reflected and no `raw` field is returned", async () => {
    creds.value.url = "https://7105.api.greenapi.com";
    transport.mockResolvedValue({ status: 500, body: JSON.stringify({ message: INTERNAL_BODY }) });
    const res = await post(sendPOST, { phone: "01000000000", message: "x" });
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).not.toContain(INTERNAL_BODY);
    expect(text).not.toContain('"raw"');
    expect(text).not.toContain(C.TOKEN);
  });

  it("send: a legitimate send still works", async () => {
    creds.value.url = "https://7105.api.greenapi.com";
    transport.mockResolvedValue({ status: 200, body: JSON.stringify({ idMessage: "MSG1" }) });
    const res = await post(sendPOST, { phone: "01000000000", message: "hello" });
    expect(await res.json()).toEqual({ ok: true, idMessage: "MSG1" });
    const sent = transport.mock.calls[0]![0];
    expect(JSON.parse(new TextDecoder().decode(sent.body))).toEqual({ chatId: "201000000000@c.us", message: "hello" });
  });

  it("send-pdf: multipart upload to the vetted host; 500 body not reflected", async () => {
    creds.value.url = "https://7105.api.greenapi.com";
    transport.mockResolvedValue({ status: 500, body: INTERNAL_BODY });
    const res = await post(sendPdfPOST, { phone: "01000000000", invoice: RECEIPT });
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).not.toContain(INTERNAL_BODY);
    const sent = transport.mock.calls[0]![0];
    expect(sent.path).toContain("/sendFileByUpload/");
    expect(sent.contentType).toMatch(/^multipart\/form-data; boundary=/);
  });

  it("send-pdf: a redirecting upstream is refused", async () => {
    creds.value.url = "https://api.green-api.com";
    transport.mockResolvedValue({ status: 307, body: "" });
    const res = await post(sendPdfPOST, { phone: "01000000000", invoice: RECEIPT });
    expect(await res.json()).toMatchObject({ ok: false, code: "UPSTREAM_REDIRECT" });
  });

  const patch = (body: unknown) =>
    settingsPATCH(
      new NextRequest("http://localhost/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  it.each([
    "http://127.0.0.1:3000/readyz?",
    "http://127.0.0.1:3000/api/cron/billing-reminders?",
    "https://169.254.169.254/latest/meta-data/",
    "https://api.green-api.com.evil.test",
  ])("settings PATCH rejects %j and never saves it", async (url) => {
    const res = await patch({ greenApiUrl: url });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_GREEN_API_URL");
    expect(saveShopSettings).not.toHaveBeenCalled();
  });

  it("settings PATCH canonicalises a valid console URL", async () => {
    const res = await patch({ greenApiUrl: "https://7105.API.greenapi.com/" });
    expect(res.status).toBe(200);
    expect(vi.mocked(saveShopSettings).mock.calls[0]![2]).toMatchObject({ greenApiUrl: "https://7105.api.greenapi.com" });
  });
});
