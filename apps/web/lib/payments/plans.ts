// Plan catalog. The whole app reads from here so prices and labels stay in
// one place. EGP-only for now (Egyptian market launch); revisit when we
// support a second country.

/** The six sellable plans: one product with every feature, priced only by
 *  how long the owner pays for. `lifetime` never renews. */
export type PeriodPlanKey = "m1" | "m3" | "m6" | "m12" | "m24" | "lifetime";

/** `professional` is the retired single EGP 299/month plan, kept so older
 *  subscription rows still resolve; it is no longer purchasable. */
export type PlanKey = "trial" | "professional" | "multi_branch" | PeriodPlanKey;

export interface PlanDefinition {
  key: PlanKey;
  /** Arabic display name (used on /billing). */
  label: string;
  /** Short Arabic tagline shown under the price. */
  tagline: string;
  /** Monthly price in EGP. 0 means "not directly purchasable" (trial / placeholder). */
  monthlyEgp: number;
  /** Whether this plan can be subscribed to right now. */
  purchasable: boolean;
  /** Bullet-point feature list, Arabic. */
  features: string[];
  /** Months one payment covers; 0 = lifetime. Absent on trial/legacy plans. */
  periodMonths?: number;
  /** Total charged for the period, EGP incl. VAT. */
  priceEgp?: number;
  /** Honest "instead of" price shown struck through: the 1-month list
   *  price × months, or the post-launch monthly price for `m1`. */
  listPriceEgp?: number;
  badge?: "popular" | "best" | "founder";
}

/** Monthly price every longer plan is compared against. */
export const BASE_MONTHLY_EGP = 845;
/** Post-launch monthly price — the struck-through price on the 1-month plan. */
export const POST_LAUNCH_MONTHLY_EGP = 1200;

const ALL_FEATURES = [
  "كل المميزات: نقطة بيع، مخزون، فواتير، تقارير",
  "منتجات وموظفين بدون حد",
  "المساعد الذكي",
  "كل التحديثات والمميزات الجاية مجانًا",
];

function periodPlan(
  key: PeriodPlanKey,
  label: string,
  tagline: string,
  periodMonths: number,
  priceEgp: number,
  badge?: PlanDefinition["badge"],
): PlanDefinition {
  return {
    key,
    label,
    tagline,
    periodMonths,
    priceEgp,
    // Per-month equivalent, kept in monthlyEgp for older readers.
    monthlyEgp: periodMonths > 0 ? Math.round(priceEgp / periodMonths) : priceEgp,
    listPriceEgp:
      key === "m1" ? POST_LAUNCH_MONTHLY_EGP : periodMonths > 0 ? BASE_MONTHLY_EGP * periodMonths : undefined,
    purchasable: true,
    features: ALL_FEATURES,
    badge,
  };
}

export const PLANS: Record<PlanKey, PlanDefinition> = {
  trial: {
    key: "trial",
    label: "تجربة مجانية",
    tagline: "كل المميزات لمدة 14 يوم",
    monthlyEgp: 0,
    purchasable: false,
    features: [
      "كل ميزات الباقة الاحترافية",
      "بدون بطاقة ائتمان",
      "تتحول للباقة المختارة بعد انتهاء الفترة",
    ],
  },
  professional: {
    key: "professional",
    label: "احترافي",
    tagline: "متجر واحد — كل ما يحتاجه عملك",
    monthlyEgp: 299,
    purchasable: false,
    features: [
      "نقطة بيع، مخزون، فواتير، تقارير",
      "إدارة الموظفين والصلاحيات",
      "حضور وانصراف بالموقع الجغرافي",
      "إرسال الفواتير عبر WhatsApp",
      "نسخ احتياطي يومي تلقائي",
      "دعم فني على WhatsApp",
    ],
  },
  m1: periodPlan("m1", "شهر", "سعر الإطلاق", 1, 845),
  m3: periodPlan("m3", "3 شهور", "جرّب براحتك", 3, 2399),
  m6: periodPlan("m6", "6 شهور", "نص سنة", 6, 4499),
  m12: periodPlan("m12", "سنة", "شهرين مجانًا", 12, 8450, "popular"),
  m24: periodPlan("m24", "سنتين", "6 شهور مجانًا", 24, 14999, "best"),
  lifetime: periodPlan("lifetime", "مدى الحياة", "ادفع مرة واحدة — للمؤسسين فقط", 0, 34999, "founder"),
  multi_branch: {
    key: "multi_branch",
    label: "متعدد الفروع",
    tagline: "قريباً — لإدارة أكثر من فرع",
    monthlyEgp: 0,
    purchasable: false,
    features: [
      "كل مميزات الباقة الاحترافية",
      "إدارة عدة فروع من نفس الحساب",
      "تقارير موحَّدة بين الفروع",
      "تحويل المخزون بين الفروع",
    ],
  },
};

/** Sellable plans in display order. */
export const PERIOD_PLAN_KEYS: PeriodPlanKey[] = ["m1", "m3", "m6", "m12", "m24", "lifetime"];

export function isPeriodPlanKey(k: string): k is PeriodPlanKey {
  return (PERIOD_PLAN_KEYS as string[]).includes(k);
}

/** Founder lifetime licences on sale in total. */
export const LIFETIME_FOUNDER_CAP = 200;

/** End of a paid period starting at `start`. Lifetime runs 100 years. */
export function periodEndFrom(start: Date, periodMonths: number): Date {
  const end = new Date(start);
  if (periodMonths <= 0) end.setFullYear(end.getFullYear() + 100);
  else end.setMonth(end.getMonth() + periodMonths);
  return end;
}

/** TTL for the trial that ships with every fresh signup. */
export const TRIAL_DAYS = 30;

/** Days a tenant remains usable after a payment fails before we lock them out. */
export const PAYMENT_GRACE_DAYS = 7;

export function trialEndsFromNow(now: Date = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + TRIAL_DAYS);
  return d;
}
