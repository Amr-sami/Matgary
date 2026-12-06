// Field rules for the settings page (input-validation pass). Kept out of
// app/settings/page.tsx because a Next.js page may only export the page.

import type { NumberFieldSpec } from "@/lib/forms/number-field";
import {
  LOYALTY_EGP_PER_POINT_MAX,
  LOYALTY_POINTS_PER_EGP_MAX,
} from "@matgary/api-client/endpoints/settings";

// Loyalty rates (server: 0–100 / 0–1000, up to 4 decimals). The client must
// not be stricter on decimals: a stored 0.0125 has to stay savable.
export const POINTS_PER_EGP_SPEC: NumberFieldSpec = { kind: "decimal", decimals: 4, min: 0, max: LOYALTY_POINTS_PER_EGP_MAX };
export const EGP_PER_POINT_SPEC: NumberFieldSpec = { kind: "decimal", decimals: 4, min: 0, max: LOYALTY_EGP_PER_POINT_MAX };
// Server caps (app/api/settings/route.ts patchSchema).
export const SETTINGS_TEXT_MAX = {
  messageTemplate: 2000,
  greenApiInstanceId: 80,
  greenApiToken: 200,
  greenApiUrl: 200,
  whatsappCloudPhoneId: 40,
  whatsappCloudToken: 500,
  whatsappCloudBusinessId: 40,
  testPhone: 40,
} as const;

