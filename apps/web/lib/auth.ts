import NextAuth, { type DefaultSession } from "next-auth";
import type { JWT } from "@auth/core/jwt";
import Credentials from "next-auth/providers/credentials";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import bcrypt from "bcryptjs";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, withTenant, withUserScope } from "./db";
import { users, tenantMembers, shopSettings, tenants, branches } from "./db/schema";
import { authConfig } from "./auth.config";
import type { Permission } from "./permissions";
import { logActivity } from "./repo/activity";
import { cacheDel, cacheGet, cacheSet } from "./cache";
import {
  bustUserContextCache,
  userContextBustKey,
  userContextKey,
} from "./session-revocation";
import { reserveLoginAttempt, reserveTotpAttempt } from "./auth-throttle";
import { isLegacyTotpSecret, openTotpSecret, sealTotpSecret } from "./totp-secret";
import { findRecoveryCodeIndex } from "./totp";
import { verifyTotpOnce } from "./totp-replay";
import { isDemoTemplateMember } from "./auth-demo-template";
import { logger } from "./logger";
import { UNKNOWN_IP, clientIp } from "@/lib/request-ip";

// Login limits — both must pass. The IP guard slows credential-stuffing from
// a single host; the email guard slows targeted attacks. Numbers are tight
// enough to bite a real attacker but loose enough that a frustrated user
// fat-fingering on their phone never sees a wall.
// Per-account and second-factor buckets live in lib/auth-throttle.ts.
const LOGIN_IP_LIMIT = 10;
/** bcrypt hash of no real password — compared for unknown identifiers. */
const DUMMY_BCRYPT_HASH = "$2a$12$abcdefghijklmnopqrstuvwxyz012345678901234567890123456";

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
// Key + bust live in lib/session-revocation.ts (no next-auth dependency, so
// repositories can call them); re-exported here for existing imports.
export { bustUserContextCache };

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
  //
  // SEC-14 — refill race: the result is cached only if no bust happened
  // since this load STARTED (bustUserContextCache leaves a stamp), so a load
  // that read the DB just before a revocation cannot put the pre-revocation
  // bundle back for 60 s.
  return rememberUnlessBusted(userId, async () => {
    // Pre-tenant: tenant_members is readable only for THIS user's rows
    // (app.user_id scope, migration 0088). users carries no RLS.
    const [membership] = await withUserScope(userId, (tx) =>
      tx
        .select({
          tenantId: tenantMembers.tenantId,
          role: tenantMembers.role,
          permissions: tenantMembers.permissions,
        })
        .from(tenantMembers)
        .where(eq(tenantMembers.userId, userId))
        .limit(1),
    );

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
      const [tenant] = await withTenant(tenantId, (tx) =>
        tx
          .select({
            slug: tenants.slug,
            suspendedAt: tenants.suspendedAt,
            suspendedReason: tenants.suspendedReason,
            isDemo: tenants.isDemo,
            demoTemplateId: tenants.demoTemplateId,
          })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1),
      );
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

async function rememberUnlessBusted(
  userId: string,
  loader: () => Promise<UserContext>,
): Promise<UserContext> {
  const key = userContextKey(userId);
  const hit = await cacheGet<UserContext>(key);
  if (hit !== null) return hit;
  const startedAt = Date.now();
  const value = await loader();
  const bustedAt = await cacheGet<number>(userContextBustKey(userId));
  if (typeof bustedAt === "number" && bustedAt >= startedAt) return value;
  await cacheSet(key, value, USER_CONTEXT_TTL_SEC);
  // A bust that landed between the check and the write: undo the write.
  const bustedAfter = await cacheGet<number>(userContextBustKey(userId));
  if (typeof bustedAfter === "number" && bustedAfter >= startedAt) {
    await cacheDel(key);
  }
  return value;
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

/** Logged-out shape: the session callback (lib/auth.config.ts) turns an
 *  empty `id` into a null session. */
function clearJwtClaims(token: JWT): JWT {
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

/**
 * Re-derive every authorization claim of an EXISTING cookie session from the
 * authoritative state (SEC-02 / SEC-14). Runs on every Node-side `auth()` —
 * route handlers (requireTenant), server components, server actions — so a
 * claim frozen in the cookie never grants anything on the server:
 *
 *   - users.token_version ≠ the token's `tv`  → logged out (password change,
 *     reset, owner/admin reset, demotion, revoke-all, 2FA toggle);
 *   - no membership any more                  → tenantId null → 401;
 *   - role / permissions / suspension / must-change-password / subscription
 *     are copied from the DB view, never kept from the cookie;
 *   - an impersonation session whose server-side record is gone (admin
 *     exit, expiry) or whose cap has passed   → logged out (SEC-21).
 *
 * The context is cached ≤ USER_CONTEXT_TTL_SEC (60 s) in Redis and every
 * revocation path busts it, so the effective window is ~0; 60 s is the
 * documented worst case (e.g. a request that read the DB just before the
 * bust and re-filled the cache). Exported for tests.
 */
export async function refreshJwtClaims(token: JWT): Promise<JWT> {
  if (typeof token.id !== "string" || !token.id) return clearJwtClaims(token);

  if (token.impersonationSessionId) {
    const expires = token.impersonationExpiresAt;
    if (typeof expires !== "number" || Date.now() >= expires) return clearJwtClaims(token);
    let live = false;
    try {
      const mod = await import("./admin/impersonation");
      live = (await mod.getImpersonationSession(token.impersonationSessionId)) != null;
    } catch {
      live = false; // fail closed: an impersonation must be provably live
    }
    if (!live) return clearJwtClaims(token);
  }

  const ctx = await resolveTenantContext(token.id);
  // H09 — token_version mismatch means the user (or an admin) has revoked
  // this session since it was issued.
  if (typeof token.tv !== "number" || token.tv !== ctx.tokenVersion) {
    return clearJwtClaims(token);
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
  return token;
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
        // SEC-15 — the attempt is counted atomically BEFORE bcrypt
        // (lib/auth-throttle.ts) and released only on success, so a parallel
        // burst cannot get more than the limit evaluated. Fails closed when
        // Redis errors (SEC-23).
        const attempt = await reserveLoginAttempt(parsed.data.email, ip, LOGIN_IP_LIMIT);
        if (!attempt.ok) {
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

        // Compare against a dummy hash for an unknown identifier so both
        // paths take comparable time (F-08 timing enumeration).
        const ok = await bcrypt.compare(
          parsed.data.password,
          user?.passwordHash ?? DUMMY_BCRYPT_HASH,
        );
        if (!user || !user.passwordHash || !ok) return null;

        // M-6 — the demo template is a data source, never a session. Same
        // generic failure as a wrong password; the attempt stays spent.
        if (await isDemoTemplateMember(user.id)) {
          logger.warn({ event: "auth.demo_template_login_refused", userId: user.id });
          return null;
        }

        // ── 2FA gate ──────────────────────────────────────────────────
        // If the user has TOTP enrolled, the password is necessary but not
        // sufficient. The login form pre-checks via /api/auth/2fa-needed and
        // submits the code on the same credentials POST — a missing or wrong
        // code returns null (treated as a credential failure by the UI).
        if (user.totpEnabledAt && user.totpSecret) {
          const supplied = parsed.data.totp?.replace(/\s+/g, "");
          if (!supplied) return null;
          // Per-user second-factor budget, reserved before the check.
          const totpAttempt = await reserveTotpAttempt(user.id);
          if (!totpAttempt.ok) return null;
          // L-A2 — the code's time step is consumed: no replay within the window.
          const passed = await verifyTotpOnce(`user:${user.id}`, supplied, openTotpSecret(user.totpSecret));
          if (!passed) {
            // Could be a recovery code; try that path.
            const hashes = (user.recoveryCodesHash ?? []) as string[];
            const idx = await findRecoveryCodeIndex(supplied, hashes);
            if (idx < 0) return null;
            // Recovery code consumed — remove exactly that hash, and only if
            // it is still present: a concurrent login with the same code
            // loses the race and is refused (single use).
            const used = hashes[idx];
            const consumed = await db
              .update(users)
              .set({ recoveryCodesHash: sql`array_remove(${users.recoveryCodesHash}, ${used})` })
              .where(and(eq(users.id, user.id), sql`${used} = ANY(${users.recoveryCodesHash})`))
              .returning({ id: users.id });
            if (consumed.length === 0) return null;
          } else if (isLegacyTotpSecret(user.totpSecret)) {
            await db
              .update(users)
              .set({ totpSecret: sealTotpSecret(user.totpSecret) })
              .where(eq(users.id, user.id));
          }
          await totpAttempt.release();
        }

        await attempt.release();
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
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
        await refreshJwtClaims(token);
      }
      return token;
    },
  },
});
