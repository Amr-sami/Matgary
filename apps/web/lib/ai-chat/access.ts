import { can, type PermissionPrincipal } from "@/lib/permissions";

/** Route of the web AI assistant chat. */
export const AI_CHAT_ROUTE = "/ai";

/**
 * Who may open the assistant — same rule as mobile HeaderAccessories /
 * insights (`isOwner || permissions.includes("use_ai_agent")`) and as the
 * server routes (`requirePermission("use_ai_agent")`, owners always pass).
 * Use this for the nav entry / header button too.
 */
export function canUseAiAgent(principal: PermissionPrincipal | null | undefined): boolean {
  return can(principal, "use_ai_agent");
}
