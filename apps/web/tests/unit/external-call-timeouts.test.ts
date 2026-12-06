/**
 * Audit 2026-12, P1-6 — outbound calls that had no timeout now carry one, and
 * a timed-out call goes down the existing failure path (no throw, no hang).
 * fetch is stubbed: we check the abort signal is passed and simulate the
 * provider timing out.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/whatsapp/resolve-credentials", () => ({
  resolveCloudCredentials: async () => ({ phoneNumberId: "123", token: "t" }),
}));

const timeoutError = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("external call timeouts", () => {
  it("WhatsApp Cloud text send passes an abort signal and a timeout becomes a failed SendOutcome", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.signal ?? undefined);
      throw timeoutError();
    }));
    const { sendTextToMeta } = await import("@/lib/whatsapp/outbound-sender");
    const out = await sendTextToMeta({ tenantId: "t1", branchId: "b1", phoneE164NoPlus: "201000000000", message: "hi" });
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect(out.ok).toBe(false);
  });

  it("Meta Graph requests pass an abort signal", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.signal ?? undefined);
      return new Response(JSON.stringify({ access_token: "x", token_type: "bearer" }), { status: 200 });
    }));
    const { exchangeCode } = await import("@/lib/whatsapp/meta-graph");
    await exchangeCode({ appId: "a", appSecret: "s", redirectUri: "https://x", graphVersion: "v21.0" }, "code");
    expect(seen[0]).toBeInstanceOf(AbortSignal);
  });

  it("SMTP transport has explicit connect/greeting/socket timeouts", async () => {
    vi.resetModules();
    const created: Record<string, unknown>[] = [];
    vi.doMock("nodemailer", () => ({
      default: { createTransport: (opts: Record<string, unknown>) => { created.push(opts); return { sendMail: async () => ({}) }; } },
    }));
    process.env.SMTP_HOST ??= "smtp.test.local";
    const { sendMail } = await import("@/lib/mailer");
    await sendMail({ to: "a@b.test", subject: "s", text: "t" }).catch(() => {});
    expect(created[0]).toMatchObject({ connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000 });
    vi.doUnmock("nodemailer");
  });
});
