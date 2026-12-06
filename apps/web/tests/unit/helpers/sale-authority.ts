/**
 * SEC-06: repo-level fixtures that book sales at arbitrary prices, past dates
 * or past the shelf model the OWNER, who holds every sale exception. The repo
 * itself fails closed (no authority = none), so fixtures say so explicitly.
 */
import { saleAuthorityFor } from "@/lib/sales/exceptions";

export const OWNER_SALE_AUTHORITY = saleAuthorityFor({ role: "owner", permissions: [] });
