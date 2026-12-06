import NextAuth, { type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import bcrypt from "bcryptjs";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, withTenant } from "./db";
import { users, tenantMembers, shopSettings, tenants, branches } from "./db/schema";
import { authConfig } from "./auth.config";
import type { Permission } from "./permissions";
import { logActivity } from "./repo/activity";
import { cacheDel, cacheRemember, globalKey } from "./cache";
import { rateLimit, rateLimitConsume } from "./ratelimit";
import { findRecoveryCodeIndex, verifyTotp } from "./totp";
import { logger } from "./logger";
import { UNKNOWN_IP, clientIp } from "@/lib/request-ip";

// Login limits — both must pass. The IP guard slows credential-stuffing from
// a single host; the email guard slows targeted attacks. Numbers are tight
// enough to bite a real attacker but loose enough that a frustrated user
// fat-fingering on their phone never sees a wall.
const LOGIN_IP_LIMIT = 10;
const LOGIN_IP_WINDOW_SEC = 15 * 60;
const LOGIN_EMAIL_LIMIT = 5;
const LOGIN_EMAIL_WINDOW_SEC = 15 * 60;
const TOTP_LIMIT = 5;
const TOTP_WINDOW_SEC = 15 * 60;

// H03 — 2FA signalling. We DON'T throw custom CredentialsSignin subclasses
// here because Auth.js v5 beta's custom-error-code propagation is flaky; the
// browser ends up seeing the generic ?error=CredentialsSignin&code=credentials
// regardless of what we throw. Instead, the login form pre-checks whether the
// account has 2FA enabled via /api/auth/2fa-needed BEFORE submitting the
// password, and includes the TOTP code on the (single) credentials POST.
// On a code mismatch we still return null from authorize — the UI surfaces
// a generic "wrong password or code" message.

function clientIpFromRequest(req: Request | undefined): string {
  return req ? clientIp(req) : UNKNOWN_IP;
}

// 60s: short enough that a permission change is felt almost immediately,
// long enough to absorb the per-request hammer the JWT callback creates on
// any active session. Mutations that change membership/permissions/onboarding
// MUST call bustUserContextCache(userId) so the next request re-reads.
const USER_CONTEXT_TTL_SEC = 60;
const userContextKey = (userId: string) =>
  globalKey("userctx", userId);

/** Drop the cached membership/perm bundle for a user. Call from any mutation
 *  that changes role, permission grants, tenant membership, or onboarding. */
export async function bustUserContextCache(userId: string): Promise<void> {
  // Exact key — a direct DEL, not a SCAN over the whole keyspace (audit 2026-12, A7).
  await cacheDel(userContextKey(userId));
}

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      tenantId: string | null;
      tenantSlug: string | null;
      onboardingComplete: boolean;
      role: string | null;
      permissions: Permission[];
      mustChangePassword: boolean;
      /** Whether the tenant's subscription currently grants access to the app. */
      subscriptionAccessActive: boolean;
      subscriptionStatus: string | null;
      /** Phase 2 — UI language preference (set at signup, mutable from
       *  /settings → Language). Drives <html lang/dir> + the logged-in
       *  app dictionary. Always 'ar' | 'en' (CHECK-constrained at DB). */
      locale: "ar" | "en";
      /** Platform-admin Spec 03: non-null = the tenant is suspended.
       *  Proxy/middleware bounces any authenticated request to
       *  /service-paused while this is set. */
      tenantSuspendedAt: string | null;
      /** Spec 03: the reason text the admin entered when suspending. Surfaced
       *  on the /service-paused page so the owner knows what to fix. */
      tenantSuspendedReason: string | null;
      /** Demo store — true when the session belongs to an ephemeral demo
       *  tenant. AppShell shows the demo banner; middleware resets the
       *  tenant's data on every full-page reload. */
      isDemo: boolean;
    } & DefaultSession["user"];
    /** Platform-admin Spec 07. Truthy iff the current session was minted
     *  via the impersonation flow — the owner is being viewed by an admin.
     *  AppShell renders a persistent red banner whenever this is set. */
    impersonation?: {
      adminId: string;
      adminEmail: string;
      sessionId: string;
      startedAt: number;
      expiresAt: number;
    };
  }
}

declare module "@auth/core/jwt" {
  interface JWT {
    id: string;
    tenantId: string | null;
    tenantSlug: string | null;
    onboardingComplete: boolean;
    role: string | null;
    permissions: Permission[];
    mustChangePassword: boolean;
    subscriptionAccessActive: boolean;
    subscriptionStatus: string | null;
    /** H09 token version at issue time; rejected on mismatch with users.token_version. */
    tv: number;
    /** Phase 2 — see session declaration above. */
    locale: "ar" | "en";
    /** Platform-admin Spec 03 — null = active, ISO string = suspended at. */
    tenantSuspendedAt: string | null;
    tenantSuspendedReason: string | null;
    /** Demo store — see session.user.isDemo. */
    isDemo: boolean;
    /** Platform-admin Spec 07 — impersonation claims. Populated only when
     *  the credentials provider authorized this JWT via an
     *  impersonationToken (i.e. an admin is acting as the owner). */
    impersonationAdminId?: string;
    impersonationAdminEmail?: string;
    impersonationSessionId?: string;
    impersonationStartedAt?: number;
    impersonationExpiresAt?: number;
  }
}

// Strip invisible characters that mobile keyboards and RTL copy/paste love to
// insert — leading spaces, zero-width-space, RLM/LRM marks, BOM. These silently
// turn a correct-looking identifier into a different string.
export function normalizeIdentifier(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[​-‏‪-‮﻿]/g, "")
    .trim()
    .toLowerCase();
}

// Accept either a real email OR a synthetic sub-account identifier like
// "username@tenant-slug" (no TLD required).
const credentialsSchema = z.object({
  email: z
    .string()
    .min(3)
    .max(200)
    .transform(normalizeIdentifier)
    .pipe(
      z.string().regex(/^[a-z0-9._%+-]+@[a-z0-9.-]+$/i, "Invalid login identifier"),
    ),
  password: z.string().min(8).max(128),
  // Optional second-factor input. Empty/missing on the first submit; the
  // client re-submits with this populated after the TotpRequired error
  // bounces it back. Strings only — recovery codes look like "xxxxx-xxxxx".
  totp: z.string().min(6).max(20).optional(),
});

export interface UserContext {
  tenantId: string | null;
  tenantSlug: string | null;
  role: string | null;
  permissions: Permission[];
  onboardingComplete: boolean;
  mustChangePassword: boolean;
  subscriptionAccessActive: boolean;
  subscriptionStatus: string | null;
  /** H09 — incremented on password change / 2FA toggle / "sign out all". */
  tokenVersion: number;
  /** Phase 2 — UI locale, persisted on the user row. */
  locale: "ar" | "en";
  /** Platform-admin Spec 03 — non-null when the tenant is suspended. */
  tenantSuspendedAt: Date | null;
  tenantSuspendedReason: string | null;
  /** Demo store — see session.user.isDemo declaration. */
  isDemo: boolean;
}

export async function resolveTenantContext(userId: string): Promise<UserContext> {
  const ctx = await loadTenantContext(userId);
  // The cache stores JSON, so on a hit tenantSuspendedAt comes back as an
  // ISO string, and callers' `.toISOString()` would throw for a suspended
  // store (audit 2026-12, B2). Revive it here so every caller gets a Date.
  const s = ctx.tenantSuspendedAt as Date | string | null;
  return { ...ctx, tenantSuspendedAt: s == null ? null : s instanceof Date ? s : new Date(s) };
}

async function loadTenantContext(userId: string): Promise<UserContext> {
  // Cache the resolved context for ~1 min. The JWT callback runs on every
  // page load, so without this we hit 4 tables per request. Callers that
  // mutate any of these fields invoke bustUserContextCache(userId).
  return cacheRemember(userContextKey(userId), USER_CONTEXT_TTL_SEC, async () => {
    // tenant_members + users are NOT RLS-protected so this works against the
    // plain client without setting app.tenant_id.
    const [membership] = await db
      .select({
        tenantId: tenantMembers.tenantId,
        role: tenantMembers.role,
        permissions: tenantMembers.permissions,
      })
      .from(tenantMembers)
      .where(eq(tenantMembers.userId, userId))
      .limit(1);

    const [user] = await db
      .select({
        mustChangePassword: users.mustChangePassword,
        tokenVersion: users.tokenVersion,
        locale: users.locale,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const tenantId = membership?.tenantId ?? null;
    const role = membership?.role ?? null;
    const permissions = (membership?.permissions ?? []) as Permission[];
    const mustChangePassword = !!user?.mustChangePassword;
    const tokenVersion = user?.tokenVersion ?? 0;
    const locale: "ar" | "en" = user?.locale === "en" ? "en" : "ar";

    let onboardingComplete = false;
    let tenantSlug: string | null = null;
    let tenantSuspendedAt: Date | null = null;
    let tenantSuspendedReason: string | null = null;
    let isDemo = false;

    if (tenantId) {
      const [tenant] = await db
        .select({
          slug: tenants.slug,
          suspendedAt: tenants.suspendedAt,
          suspendedReason: tenants.suspendedReason,
          isDemo: tenants.isDemo,
          demoTemplateId: tenants.demoTemplateId,
        })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      tenantSlug = tenant?.slug ?? null;
      tenantSuspendedAt = tenant?.suspendedAt ?? null;
      tenantSuspendedReason = tenant?.suspendedReason ?? null;
      // A "demo session" is one that owns a CLONE — the template itself is
      // not surfaced to anyone, only the data source.
      isDemo = !!(tenant?.isDemo && tenant?.demoTemplateId);

      // shop_settings IS RLS-protected — set app.tenant_id first.
      // Multi-store: settings are now per (tenant, branch). Onboarding
      // completion is decided from the primary branch's settings (the one
      // the signup flow filled in). Secondary branches can stay empty
      // without un-onboarding the tenant.
      const settings = await withTenant(tenantId, async (tx) => {
        const [row] = await tx
          .select({ shopName: shopSettings.shopName })
          .from(shopSettings)
          .innerJoin(branches, eq(branches.id, shopSettings.branchId))
          .where(
            and(
              eq(shopSettings.tenantId, tenantId),
              eq(branches.isPrimary, true),
            ),
          )
          .limit(1);
        return row;
      });
      onboardingComplete = !!settings?.shopName;
    }

    // Subscription state. We compute this here (inside the same cached
    // resolution) so the JWT token + middleware see a single consistent view.
    let subscriptionAccessActive = true;
    let subscriptionStatus: string | null = null;
    if (tenantId) {
      try {
        const sub = await ensureSubscriptionInline(tenantId);
        subscriptionAccessActive = sub.isAccessActive;
        subscriptionStatus = sub.status;
      } catch (err) {
        // If the lookup fails, default to "access active" so an outage of the
        // subscription store doesn't lock everyone out.
        logger.warn({
          event: "auth.subscription_resolve_failed",
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      tenantId,
      tenantSlug,
      role,
      permissions,
      onboardingComplete,
      mustChangePassword,
      subscriptionAccessActive,
      subscriptionStatus,
      tokenVersion,
      locale,
      tenantSuspendedAt,
      tenantSuspendedReason,
      isDemo,
    };
  });
}

// Defer-imported wrapper — we can't `import { ensureSubscription }` at the
// top because lib/repo/subscriptions imports lib/db (Node-only) AND lib/auth
// is imported by both server and edge entry points; the actual subscription
// fetch only ever runs on Node so a runtime require keeps the edge bundle
// from pulling postgres-js. (Both files end up in Node in practice today,
// but this guards against a future edge-runtime migration.)
async function ensureSubscriptionInline(tenantId: string) {
  const mod = await import("./repo/subscriptions");
  return mod.ensureSubscription(tenantId);
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  adapter: DrizzleAdapter(db),
  providers: [
    Credentials({
      name: "Email + Password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      authorize: async (raw, req) => {
        // Spec 07 — impersonation login. If the request carries a valid
        // one-time impersonationToken (minted by /api/admin/tenants/[id]
        // /impersonate), bypass password + rate-limit checks entirely and
        // return the owner user augmented with an __impersonation marker
        // the jwt callback below picks up.
        const impToken =
          typeof (raw as { impersonationToken?: unknown })?.impersonationToken ===
          "string"
            ? ((raw as { impersonationToken: string }).impersonationToken).trim()
            : "";
        if (impToken) {
          const mod = await import("./admin/impersonation");
          const ctx = await mod.consumeImpersonationToken(impToken);
          if (!ctx) return null;
          const [owner] = await db
            .select()
            .from(users)
            .where(eq(users.id, ctx.ownerUserId))
            .limit(1);
          if (!owner) return null;
          return {
            id: owner.id,
            email: owner.email,
            name: owner.name,
            image: owner.image,
            // Carried through to the jwt() callback so it can embed the
            // impersonation claims in the token. The session callback
            // exposes these as session.impersonation.
            __impersonation: {
              adminId: ctx.adminId,
              adminEmail: ctx.adminEmail,
              sessionId: ctx.sessionId,
              startedAt: ctx.startedAt,
              expiresAt: ctx.expiresAt,
            },
          } as unknown as { id: string; email: string };
        }

        const parsed = credentialsSchema.safeParse(raw);
        if (!parsed.success) return null;

        const ip = clientIpFromRequest(req as Request | undefined);
        const ipPeek = await rateLimit("login.ip", ip, {
          limit: LOGIN_IP_LIMIT,
          windowSec: LOGIN_IP_WINDOW_SEC,
          commit: false,
        });
        const emailPeek = await rateLimit("login.email", parsed.data.email, {
          limit: LOGIN_EMAIL_LIMIT,
          windowSec: LOGIN_EMAIL_WINDOW_SEC,
          commit: false,
        });
        if (!ipPeek.ok || !emailPeek.ok) {
          // Returning null surfaces as CredentialsSignin to the client. We
          // intentionally don't tell the user they're rate-limited — that
          // would help an attacker tune their cadence.
          return null;
        }

        const [user] = await db
          .select()
          .from(users)
          .where(eq(users.email, parsed.data.email))
          .limit(1);

        const matched = !!(user && user.passwordHash);
        const ok =
          matched
            ? await bcrypt.compare(parsed.data.password, user!.passwordHash!)
            : false;

        if (!ok) {
          await Promise.all([
            rateLimitConsume("login.ip", ip, {
              limit: LOGIN_IP_LIMIT,
              windowSec: LOGIN_IP_WINDOW_SEC,
            }),
            rateLimitConsume("login.email", parsed.data.email, {
              limit: LOGIN_EMAIL_LIMIT,
              windowSec: LOGIN_EMAIL_WINDOW_SEC,
            }),
          ]);
          return null;
        }

        // ── 2FA gate ──────────────────────────────────────────────────
        // If the user has TOTP enrolled, the password is necessary but not
        // sufficient. The login form pre-checks via /api/auth/2fa-needed and
        // submits the code on the same credentials POST — a missing or wrong
        // code returns null (treated as a credential failure by the UI).
        if (user!.totpEnabledAt && user!.totpSecret) {
          const supplied = parsed.data.totp?.replace(/\s+/g, "");
          if (!supplied) return null;
          const totpRl = await rateLimit("auth.totp", user!.id, {
            limit: TOTP_LIMIT,
            windowSec: TOTP_WINDOW_SEC,
            commit: false,
          });
          if (!totpRl.ok) return null;
          const passed = verifyTotp(supplied, user!.totpSecret);
          if (!passed) {
            // Could be a recovery code; try that path.
            const hashes = (user!.recoveryCodesHash ?? []) as string[];
            const idx = await findRecoveryCodeIndex(supplied, hashes);
            if (idx < 0) {
              await rateLimitConsume("auth.totp", user!.id, {
                limit: TOTP_LIMIT,
                windowSec: TOTP_WINDOW_SEC,
              });
              return null;
            }
            // Recovery code consumed — splice the matched hash out.
            const next = hashes.filter((_, i) => i !== idx);
            await db
              .update(users)
              .set({ recoveryCodesHash: next })
              .where(eq(users.id, user!.id));
          }
        }

        return {
          id: user!.id,
          email: user!.email,
          name: user!.name,
          image: user!.image,
        };
      },
    }),
  ],
  callbacks: {
    ...authConfig.callbacks,
    jwt: async ({ token, user, trigger }) => {
      if (user) {
        token.id = user.id!;
        const ctx = await resolveTenantContext(user.id!);
        token.tenantId = ctx.tenantId;
        token.tenantSlug = ctx.tenantSlug;
        token.role = ctx.role;
        token.permissions = ctx.permissions;
        token.onboardingComplete = ctx.onboardingComplete;
        token.mustChangePassword = ctx.mustChangePassword;
        token.subscriptionAccessActive = ctx.subscriptionAccessActive;
        token.subscriptionStatus = ctx.subscriptionStatus;
        token.tv = ctx.tokenVersion;
        token.locale = ctx.locale;
        token.tenantSuspendedAt = ctx.tenantSuspendedAt?.toISOString() ?? null;
        token.tenantSuspendedReason = ctx.tenantSuspendedReason;
        token.isDemo = ctx.isDemo;
        // Spec 07 — propagate the impersonation marker into the JWT.
        const imp = (user as { __impersonation?: {
          adminId: string;
          adminEmail: string;
          sessionId: string;
          startedAt: number;
          expiresAt: number;
        } }).__impersonation;
        if (imp) {
          token.impersonationAdminId = imp.adminId;
          token.impersonationAdminEmail = imp.adminEmail;
          token.impersonationSessionId = imp.sessionId;
          token.impersonationStartedAt = imp.startedAt;
          token.impersonationExpiresAt = imp.expiresAt;
        }
        if (ctx.tenantId) {
          logActivity({
            tenantId: ctx.tenantId,
            actorUserId: user.id!,
            actorName: user.name ?? user.email ?? null,
            action: "auth.login",
            category: "auth",
            entityType: "user",
            entityId: user.id!,
          });
        }
      } else if ((trigger === "update" || token.id) && typeof token.id === "string") {
        const ctx = await resolveTenantContext(token.id);
        // H09 — token_version mismatch means the user (or an admin) has
        // revoked this session since it was issued. Clear the identifying
        // claims so the session callback yields a logged-out shape; the
        // middleware then redirects to /login on the next navigation.
        if (typeof token.tv === "number" && token.tv !== ctx.tokenVersion) {
          token.id = "";
          token.tenantId = null;
          token.tenantSlug = null;
          token.role = null;
          token.permissions = [];
          token.onboardingComplete = false;
          token.mustChangePassword = false;
          token.subscriptionAccessActive = true;
          token.subscriptionStatus = null;
          token.tenantSuspendedAt = null;
          token.tenantSuspendedReason = null;
          token.isDemo = false;
          return token;
        }
        token.tenantId = ctx.tenantId;
        token.tenantSlug = ctx.tenantSlug;
        token.role = ctx.role;
        token.permissions = ctx.permissions;
        token.onboardingComplete = ctx.onboardingComplete;
        token.mustChangePassword = ctx.mustChangePassword;
        token.subscriptionAccessActive = ctx.subscriptionAccessActive;
        token.subscriptionStatus = ctx.subscriptionStatus;
        token.tv = ctx.tokenVersion;
        token.locale = ctx.locale;
        token.tenantSuspendedAt = ctx.tenantSuspendedAt?.toISOString() ?? null;
        token.tenantSuspendedReason = ctx.tenantSuspendedReason;
        token.isDemo = ctx.isDemo;
      }
      return token;
    },
  },
});
