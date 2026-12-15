import { and, eq } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import { tenantMembers, users } from "@/lib/db/schema";
import { fanoutEvent } from "@/lib/notifications/dispatch";

/**
 * Tell the owner an employee checked in or out — whichever path recorded it
 * (the employee's own button, manual or geofence, or a manager's entry).
 * Both directions ride the `attendance.check_in` event (one preference,
 * "Check-ins"); `direction` picks the wording. Never throws.
 */
export async function fanoutAttendance(
  tenantId: string,
  args: {
    employeeUserId: string;
    direction: "check_in" | "check_out";
    occurredAt: Date | string;
    actorUserId: string;
  },
): Promise<void> {
  try {
    const [emp] = await withTenant(tenantId, (tx) =>
      tx
        .select({ name: tenantMembers.displayName, fallback: users.name })
        .from(tenantMembers)
        .innerJoin(users, eq(users.id, tenantMembers.userId))
        .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, args.employeeUserId)))
        .limit(1),
    );
    await fanoutEvent(tenantId, null, "attendance.check_in", {
      employeeUserId: args.employeeUserId,
      employeeName: emp?.name ?? emp?.fallback ?? "?",
      occurredAt: args.occurredAt instanceof Date ? args.occurredAt.toISOString() : String(args.occurredAt),
      direction: args.direction,
      actorUserId: args.actorUserId,
      link: `/team/${encodeURIComponent(args.employeeUserId)}`,
    });
  } catch {
    // best-effort: attendance is already recorded
  }
}
