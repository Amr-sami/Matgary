// Admin trial days (POST /api/admin/tenants/[id]/{enable,extend}-trial:
// days int 1–90; extend reason ≤ 500). Typed as text so Arabic digits work
// and "1.5" is an error instead of a silent rejection.

import type { NumberFieldSpec } from "@/lib/forms/number-field";

export const TRIAL_DAYS_SPEC: NumberFieldSpec = { kind: "integer", min: 1, max: 90 };
export const ADMIN_REASON_MAX = 500;
