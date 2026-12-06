import { redirect } from "next/navigation";
import type { Session } from "next-auth";
import { auth } from "@/lib/auth";

/**
 * SEC-02 — server components that load tenant data must not trust the walls
 * middleware applied from the claims frozen in the cookie (the edge has no
 * DB). `auth()` here runs the Node jwt callback (refreshJwtClaims), so the
 * session reflects the authoritative state; apply the same walls as
 * middleware.ts and requireTenant from it.
 */
export async function requirePageSession(
  loginPath = "/ar/login",
): Promise<Session & { user: Session["user"] & { tenantId: string } }> {
  const session = await auth();
  if (!session?.user?.id || !session.user.tenantId) redirect(loginPath);
  if (session.user.tenantSuspendedAt) redirect("/service-paused");
  if (session.user.mustChangePassword) redirect("/account/change-password");
  if (session.user.subscriptionAccessActive === false) redirect("/billing");
  return session as Session & { user: Session["user"] & { tenantId: string } };
}
