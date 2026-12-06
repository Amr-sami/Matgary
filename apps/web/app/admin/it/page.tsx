import { Suspense } from "react";
import { redirect } from "next/navigation";
import { resolveSessionFromCookies } from "@/lib/admin/session";
import { roleHas } from "@/lib/admin/permissions";
import { ItClient } from "./ItClient";

export const dynamic = "force-dynamic";

/**
 * IT dashboard — super_admin and it_admin (migration 0076). Renders in its
 * own ItShell (the store app's layout), not the admin panel's AdminShell.
 */
export default async function ItDashboardPage() {
  const session = await resolveSessionFromCookies();
  if (!session) redirect("/admin/login");
  // SEC-22 — no admin page renders before this session proved an
  // authenticator code (or enrolled one).
  if (!session.mfaVerified) redirect("/admin/account/mfa");
  if (session.mustRotate) redirect("/admin/account/password?required=1");
  if (!roleHas(session.adminRole, "it.read")) redirect("/admin");
  return (
    <Suspense fallback={null}>
      <ItClient
        canManage={roleHas(session.adminRole, "it.manage")}
        account={{ email: session.adminEmail, role: session.adminRole }}
        showAdminLink={session.adminRole === "super_admin"}
      />
    </Suspense>
  );
}
