// Drop the visitor's ephemeral demo tenant AND clear the Auth.js session
// cookie so the browser can't navigate back into the now-deleted tenant
// with a stale JWT. The DemoBanner posts here, then hard-navigates to "/";
// this endpoint does both halves in one round-trip so there's no race
// where the cookie outlives the tenant.

// Drop the visitor's ephemeral demo tenant and bounce to /ar/login in one
// round-trip. The browser does a full navigation here, which kills every
// in-flight XHR (SessionProvider polling, RSC fetches), so there's no
// race that could re-rotate the cookie back into existence.
//
// POST-only and same-origin-checked (SEC-28): it clears the session cookie
// of WHOEVER calls it, so a cross-site link or image must not be able to.
// No NextAuth-managed sign-out needed: delete the tenant, expire the
// cookies, redirect.

import { NextRequest, NextResponse } from "next/server";

import { auth } from "@/lib/auth";
import { deleteDemoClone } from "@/lib/demo/clone-tenant";
import { appOrigin, isSameOriginPost } from "@/lib/url-safe";

const AUTH_COOKIE_NAMES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
  "next-auth.session-token",
  "__Secure-next-auth.session-token",
];

async function exitDemo(req: NextRequest): Promise<NextResponse> {
  const session = await auth();
  if (session?.user?.isDemo && session.user.tenantId) {
    try {
      await deleteDemoClone(session.user.tenantId);
    } catch (err) {
      console.warn("[demo/exit] delete failed:", err);
    }
  }

  const locale = req.headers.get("x-locale") === "en" ? "en" : "ar";
  // `from=demo` lets the login page show the "Start your store" conversion
  // card above the form — the prospect just finished the trial.
  const redirect = new URL(`/${locale}/login?from=demo`, appOrigin(req));
  // 303: the browser follows a form POST with a GET of the login page.
  const res = NextResponse.redirect(redirect, 303);
  for (const name of AUTH_COOKIE_NAMES) {
    res.cookies.set({
      name,
      value: "",
      path: "/",
      maxAge: 0,
      ...(name.startsWith("__Secure-")
        ? { secure: true, sameSite: "lax" as const, httpOnly: true }
        : {}),
    });
  }
  return res;
}

// POST only, from this origin. The DemoBanner submits a same-origin form
// (a full navigation, so in-flight XHRs die with the page — see above).
export async function POST(req: NextRequest) {
  if (!isSameOriginPost(req)) {
    return NextResponse.json({ error: "CROSS_SITE_REQUEST" }, { status: 403 });
  }
  return exitDemo(req);
}
