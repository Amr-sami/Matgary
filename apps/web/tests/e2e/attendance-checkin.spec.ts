import { expect, test, type APIRequestContext } from "@playwright/test";

// Owner report 2026-12-15 — the whole employee attendance flow in a browser:
//   1. the owner creates a staff account (temporary password);
//   2. the employee signs in, is sent to change the password, changes it and
//      lands on the dashboard with NO "you must change your password" left;
//   3. the check-in button checks in, flips to check-out, and checks out —
//      by location (geofence) and by the manual button;
//   4. the owner is notified of both.
// Native API for the owner side (no cookies), the browser for the employee.

test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] } });

import path from "node:path";
import dotenv from "dotenv";
import { ensureOwner } from "./helpers/seed-owner";

dotenv.config({ path: path.resolve(process.cwd(), ".env"), quiet: true });

// Its own owner (DB-direct seed), so the spec needs no shared session.
const OWNER_SEED = {
  email: "attendance-owner@matgary.test",
  password: "Test1234!",
  handle: "pwattendance",
  shopName: "متجر الحضور",
};
const OWNER = { identifier: OWNER_SEED.email, password: OWNER_SEED.password };
const STORE = { latitude: 30.044420, longitude: 31.235712 };

async function resetLoginRateLimit(): Promise<void> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  try {
    const { stdout } = await run("docker", [
      "exec", "matgary-redis", "redis-cli", "--scan", "--pattern", "*:rl:login.*",
    ]);
    const keys = stdout.split(/\r?\n/).map((k) => k.trim()).filter(Boolean);
    if (keys.length) await run("docker", ["exec", "matgary-redis", "redis-cli", "DEL", ...keys]);
  } catch {
    // no local docker redis — the limiter may trip, legibly (429)
  }
}

let seededBranchId = "";
async function ownerToken(request: APIRequestContext): Promise<string> {
  seededBranchId = (await ensureOwner(OWNER_SEED)).branchId;
  await resetLoginRateLimit();
  const res = await request.post("/api/v1/auth/login", {
    data: { ...OWNER, platform: "ios", deviceName: "pw-attendance", installId: "pw-attendance" },
  });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).accessToken as string;
}

const suffix = Math.random().toString(36).slice(2, 7);
const STAFF = { username: `pwatt${suffix}`, temp: "Temp1234!", fresh: "Fresh5678!", name: `موظف تجربة ${suffix}` };
let token = "";
let staffIdentity = "";

test("owner creates the employee and the store location", async ({ request }) => {
  token = await ownerToken(request);
  const auth = { Authorization: `Bearer ${token}` };
  const branchId = seededBranchId;
  const created = await request.post("/api/team", {
    headers: auth,
    data: {
      username: STAFF.username,
      displayName: STAFF.name,
      password: STAFF.temp,
      permissions: ["attendance_self_manual"],
      branchId,
    },
  });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const body = await created.json();
  staffIdentity = body.loginEmail ?? "";
  if (!staffIdentity) {
    const team = await (await request.get("/api/team", { headers: auth })).json();
    const row = (team.data ?? team.members ?? team).find((m: { displayName?: string }) => m.displayName === STAFF.name);
    staffIdentity = row.email;
  }
  expect(staffIdentity).toBeTruthy();

  const locs = await (await request.get("/api/attendance/locations", { headers: auth })).json();
  if (!(locs.locations ?? []).length) {
    const loc = await request.post("/api/attendance/locations", {
      headers: auth,
      data: { name: "المتجر", ...STORE, geofenceRadiusM: 150 },
    });
    expect(loc.status(), await loc.text()).toBeLessThan(300);
  }
});

test("employee changes the temporary password and lands clean", async ({ browser }) => {
  const ctx = await browser.newContext({
    locale: "ar-EG",
    timezoneId: "Africa/Cairo",
    geolocation: { ...STORE, accuracy: 10 },
    permissions: ["geolocation"],
    // The CSP's upgrade-insecure-requests turns the post-login redirect into
    // https://localhost, which a plain-http local server cannot answer.
    bypassCSP: true,
  });
  const page = await ctx.newPage();
  await resetLoginRateLimit();
  await page.goto("/ar/login");
  await page.locator('input[name="email"]').fill(staffIdentity);
  await page.locator('input[name="password"]').fill(STAFF.temp);
  await page.locator('button[type="submit"]').click();

  await expect(page).toHaveURL(/change-password/);
  await expect(page.getByText("يجب عليك تغيير كلمة السر قبل المتابعة")).toBeVisible();
  const pw = page.locator('input[type="password"]');
  await pw.nth(0).fill(STAFF.temp);
  await pw.nth(1).fill(STAFF.fresh);
  await pw.nth(2).fill(STAFF.fresh);
  await page.getByRole("button", { name: "حفظ" }).click();

  // Off the wall, on the dashboard, and the wall's message is gone — no
  // reload needed (field report: it stayed until a refresh).
  await page.waitForURL((u) => !u.pathname.includes("change-password"), { timeout: 30_000 });
  // Signed straight back in with the new password — never the login form.
  await page.waitForLoadState("networkidle");
  await expect(page).not.toHaveURL(/login/);
  await expect(page).not.toHaveURL(/change-password/);
  await expect(page.getByText("يجب عليك تغيير كلمة السر")).toHaveCount(0);

  // ---- check in by location, then check out ----
  await expect(page.getByText("لم تسجل حضورك بعد اليوم")).toBeVisible();
  await page.getByRole("button", { name: /^حضور/ }).click();
  await expect(page.getByText("أنت حاضر الآن").first()).toBeVisible();
  const out = page.getByRole("button", { name: /^انصراف/ });
  await expect(out).toBeVisible();
  await out.click();
  await expect(page.getByRole("button", { name: /^حضور/ })).toBeVisible();

  // ---- manual: in, then out ----
  await page.getByRole("button", { name: "تسجيل يدوي" }).click();
  await expect(page.getByText("أنت حاضر الآن").first()).toBeVisible();
  await page.getByRole("button", { name: "تسجيل يدوي" }).click();
  await expect(page.getByRole("button", { name: /^حضور/ })).toBeVisible();

  // Reload: the state the server keeps matches what the page showed.
  await page.reload();
  await expect(page.getByRole("button", { name: /^حضور/ })).toBeVisible();
  await ctx.close();
});

test("the owner was notified of the check-in and the check-out", async ({ request }) => {
  const auth = { Authorization: `Bearer ${token}` };
  let titles: string[] = [];
  for (let i = 0; i < 20 && titles.length < 2; i++) {
    const res = await request.get("/api/notifications?limit=50", { headers: auth });
    const json = await res.json();
    titles = ((json.notifications ?? json.items ?? json.data ?? []) as Array<{ title: string }>)
      .map((n) => n.title)
      .filter((t) => t.includes(STAFF.name));
    if (titles.length < 2) await new Promise((r) => setTimeout(r, 500));
  }
  expect(titles.some((t) => t.includes("سجَّل الحضور"))).toBe(true);
  expect(titles.some((t) => t.includes("سجَّل الانصراف"))).toBe(true);
});
