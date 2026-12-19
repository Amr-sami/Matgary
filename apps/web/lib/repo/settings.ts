import { and, eq, sql } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import { branches, shopSettings, tenants } from "@/lib/db/schema";
import { DEFAULT_MESSAGE_TEMPLATE } from "@/lib/settings.defaults";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { DomainError } from "@/lib/errors";
import { validateGreenApiBaseUrl } from "@/lib/whatsapp/green-api-url";
import { cacheDel, cacheRemember, tenantKey } from "@/lib/cache";
import { LogoImageError, normalizeLogoDataUri } from "@/lib/logo-image";

// 5 min: settings change rarely, and saveShopSettings busts the key anyway,
// so a stale read window only opens up after a manual edit in the DB.
const SETTINGS_TTL_SEC = 300;
// Multi-store: settings are per (tenant, branch). Each branch has its own
// shop name, logo, WhatsApp credentials, message template — full isolation.
const settingsKey = (tenantId: string, branchId: string) =>
  tenantKey(tenantId, "settings", branchId);

// Sentinel returned to the client in place of the real Green API token. The
// settings UI shows ••••• and only sends a new value when the operator types
// one. PATCH ignores this sentinel so unchanged tokens stay unchanged.
export const TOKEN_PLACEHOLDER = "********";

export interface ShopSettingsDto {
  shopName: string;
  shopPhone: string;
  autoOpenWhatsApp: boolean;
  messageTemplate: string;
  greenApiEnabled: boolean;
  greenApiInstanceId: string;
  greenApiToken: string;
  greenApiUrl: string;
  /** Meta WhatsApp Business Cloud API (the official channel). Sits next to
   *  the Green API fields — when both are enabled, the app prefers Cloud. */
  whatsappCloudEnabled: boolean;
  whatsappCloudPhoneId: string;
  whatsappCloudToken: string;
  whatsappCloudBusinessId: string;
  /** Phase 6: when both are non-empty, receipts go through a
   *  Meta-approved template (utility category) instead of as a PDF.
   *  Empty strings = unconfigured = legacy PDF path. */
  receiptTemplateName: string;
  receiptTemplateLanguage: string;
  sendAsPdf: boolean;
  /** Loyalty programme — disabled by default. Each branch runs its own.
   *  Rates are EGP-denominated:
   *   - earn: 0.1 = 1 point per 10 EGP spent.
   *   - redeem: 0.1 = 1 point worth 0.10 EGP discount.
   *  Both numbers >= 0. The application floors awarded points to int.  */
  loyaltyEnabled: boolean;
  loyaltyPointsPerEgp: number;
  loyaltyEgpPerPoint: number;
  /** Receipt customisation. Defaults match the historical hardcoded layout
   *  so existing tenants see no visual change until they tune them. */
  receiptLogoSize: ReceiptLogoSize;
  receiptFooterText: string;
  receiptLanguage: ReceiptLanguage;
  receiptShowLoyalty: boolean;
  /** Receipt designer (added 0029). Owner uploads a logo + reorders blocks
   *  + picks a font from the trio already loaded by app/layout. */
  receiptLogoUrl: string;
  receiptBlockOrder: ReceiptBlockKey[];
  receiptFontFamily: ReceiptFontFamily;
  receiptCustomBlocks: Record<string, ReceiptCustomBlock>;
  /** Receipt identity (0065). Empty string = owner left it blank → renderer
   *  omits that row entirely. Never contains a placeholder. */
  receiptTaxRegistration: string;
  receiptTaxCardNumber: string;
  receiptSlogan: string;
  receiptReturnPolicy: string;
  receiptAddress: string;
  /** Short uppercase prefix stamped before the invoice short code. */
  receiptReferencePrefix: string;
  /** Per-row visibility toggles (0066). Default true; a filled field still
   *  prints unless the Owner flips it off — lets them hide a row without
   *  clearing the typed text. */
  receiptShowAddress: boolean;
  receiptShowSlogan: boolean;
  receiptShowTaxInfo: boolean;
  receiptShowReturnPolicy: boolean;
  /** Per-row alignment overrides (0067). Empty object → every row centres
   *  (today's behavior). Owner sets any subset of identity row names to
   *  "left" | "center" | "right" to control physical placement. */
  receiptBlockAlignments: Record<string, "left" | "center" | "right">;
}

export type ReceiptFixedBlock =
  | "logo"
  | "shopInfo"
  | "purchaseDate"
  | "items"
  | "totals"
  | "loyalty"
  | "footer";
export type ReceiptBlockKey = ReceiptFixedBlock | `custom:${string}`;
export const RECEIPT_FIXED_BLOCKS: readonly ReceiptFixedBlock[] = [
  "logo",
  "shopInfo",
  "purchaseDate",
  "items",
  "totals",
  "loyalty",
  "footer",
];
export const DEFAULT_RECEIPT_BLOCK_ORDER: ReceiptBlockKey[] = [
  "logo",
  "shopInfo",
  "purchaseDate",
  "items",
  "totals",
  "loyalty",
  "footer",
];
export type ReceiptBlockAlign = "right" | "center" | "left";
export interface ReceiptCustomBlock {
  text: string;
  align: ReceiptBlockAlign;
}
const CUSTOM_BLOCK_TEXT_MAX = 500;
const CUSTOM_BLOCK_ID_RE = /^[a-z0-9]{6,32}$/;

export type ReceiptFontFamily = "cairo" | "tajawal" | "lemonada";
export const RECEIPT_FONT_FAMILIES: readonly ReceiptFontFamily[] = [
  "cairo",
  "tajawal",
  "lemonada",
];
// Input cap for a logo data URI (web designer sends ≤ ~300 KB; it is
// normalised to a ~5–25 KB WebP before it is stored).
const LOGO_DATA_URI_MAX = 4 * 1024 * 1024;

export type ReceiptLogoSize = "hidden" | "small" | "medium" | "large";
export const RECEIPT_LOGO_SIZES: readonly ReceiptLogoSize[] = [
  "hidden",
  "small",
  "medium",
  "large",
];

export type ReceiptLanguage = "ar" | "en" | "bilingual";
export const RECEIPT_LANGUAGES: readonly ReceiptLanguage[] = [
  "ar",
  "en",
  "bilingual",
];

const FOOTER_MAX = 500;

function clampLogoSize(v: unknown): ReceiptLogoSize {
  return RECEIPT_LOGO_SIZES.includes(v as ReceiptLogoSize)
    ? (v as ReceiptLogoSize)
    : "medium";
}
function clampLanguage(v: unknown): ReceiptLanguage {
  return RECEIPT_LANGUAGES.includes(v as ReceiptLanguage)
    ? (v as ReceiptLanguage)
    : "ar";
}
function clampFontFamily(v: unknown): ReceiptFontFamily {
  return RECEIPT_FONT_FAMILIES.includes(v as ReceiptFontFamily)
    ? (v as ReceiptFontFamily)
    : "cairo";
}
function isFixedBlock(s: string): s is ReceiptFixedBlock {
  return (RECEIPT_FIXED_BLOCKS as readonly string[]).includes(s);
}
function isCustomRef(s: string): s is `custom:${string}` {
  return s.startsWith("custom:") && CUSTOM_BLOCK_ID_RE.test(s.slice(7));
}
/** Accept fixed block keys + "custom:<id>" references. Dedupe, drop unknown
 *  fixed keys, drop custom refs whose id doesn't match the existing custom
 *  block map. Hidden fixed blocks: any fixed block NOT in the stored array
 *  is treated as hidden — we no longer force-append the defaults the way 0029
 *  did, so the owner can actually remove blocks from the receipt. */
function normalizeBlockOrder(
  v: unknown,
  knownCustomIds: ReadonlySet<string>,
): ReceiptBlockKey[] {
  if (!Array.isArray(v)) return [...DEFAULT_RECEIPT_BLOCK_ORDER];
  const seen = new Set<string>();
  const out: ReceiptBlockKey[] = [];
  for (const raw of v) {
    if (typeof raw !== "string" || seen.has(raw)) continue;
    if (isFixedBlock(raw)) {
      seen.add(raw);
      out.push(raw);
    } else if (isCustomRef(raw) && knownCustomIds.has(raw.slice(7))) {
      seen.add(raw);
      out.push(raw);
    }
  }
  return out;
}
function clampAlign(v: unknown): ReceiptBlockAlign {
  return v === "right" || v === "center" || v === "left" ? v : "center";
}
/** Identity row keys the renderer knows about. Unknown keys are dropped so
 *  a stale client (or a hand-rolled curl) can't poison the JSON with garbage
 *  that would print nothing but take up a slot in the Owner's UI. */
const RECEIPT_BLOCK_ALIGNMENT_KEYS = new Set([
  "name",
  "address",
  "phone",
  "slogan",
  "taxReg",
  "taxCard",
  "returnPolicy",
  "footerText",
]);

export function normalizeBlockAlignments(
  v: unknown,
): Record<string, "left" | "center" | "right"> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, "left" | "center" | "right"> = {};
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!RECEIPT_BLOCK_ALIGNMENT_KEYS.has(k)) continue;
    if (raw !== "left" && raw !== "center" && raw !== "right") continue;
    // Center is the renderer's default — drop redundant entries so the
    // stored JSON stays minimal.
    if (raw === "center") continue;
    out[k] = raw;
  }
  return out;
}

function normalizeCustomBlocks(
  v: unknown,
): Record<string, ReceiptCustomBlock> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, ReceiptCustomBlock> = {};
  for (const [id, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!CUSTOM_BLOCK_ID_RE.test(id)) continue;
    if (!raw || typeof raw !== "object") continue;
    const r = raw as { text?: unknown; align?: unknown };
    if (typeof r.text !== "string") continue;
    out[id] = {
      text: r.text.replace(/\r/g, "").slice(0, CUSTOM_BLOCK_TEXT_MAX),
      align: clampAlign(r.align),
    };
  }
  return out;
}
/** Strip everything except a small allowlist of image data URIs. Returning
 *  empty string is the "no custom logo" signal — the receipt then prints no
 *  logo (there is no shared fallback image). */
export function sanitizeLogoDataUri(v: unknown): string {
  if (typeof v !== "string" || v.length === 0) return "";
  if (v.length > LOGO_DATA_URI_MAX) return "";
  if (!/^data:image\/(png|jpe?g|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v))
    return "";
  return v;
}

export const DEFAULT_DTO: ShopSettingsDto = {
  shopName: "",
  shopPhone: "",
  autoOpenWhatsApp: true,
  messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
  greenApiEnabled: false,
  greenApiInstanceId: "",
  greenApiToken: "",
  greenApiUrl: "",
  whatsappCloudEnabled: false,
  whatsappCloudPhoneId: "",
  whatsappCloudToken: "",
  whatsappCloudBusinessId: "",
  receiptTemplateName: "",
  receiptTemplateLanguage: "",
  sendAsPdf: false,
  loyaltyEnabled: false,
  loyaltyPointsPerEgp: 0,
  loyaltyEgpPerPoint: 0,
  receiptLogoSize: "medium",
  receiptFooterText: "",
  receiptLanguage: "ar",
  receiptShowLoyalty: true,
  receiptLogoUrl: "",
  receiptBlockOrder: DEFAULT_RECEIPT_BLOCK_ORDER,
  receiptFontFamily: "cairo",
  receiptCustomBlocks: {},
  receiptTaxRegistration: "",
  receiptTaxCardNumber: "",
  receiptSlogan: "",
  receiptReturnPolicy: "",
  receiptAddress: "",
  receiptReferencePrefix: "",
  receiptShowAddress: true,
  receiptShowSlogan: true,
  receiptShowTaxInfo: true,
  receiptShowReturnPolicy: true,
  receiptBlockAlignments: {},
};

/** Load settings for the UI — never exposes the raw Green API token. */
export async function getShopSettings(
  tenantId: string,
  branchId: string,
): Promise<ShopSettingsDto> {
  return cacheRemember(settingsKey(tenantId, branchId), SETTINGS_TTL_SEC, () =>
    withTenant(tenantId, async (tx) => {
      const [row] = await tx
        .select()
        .from(shopSettings)
        .where(
          and(
            eq(shopSettings.tenantId, tenantId),
            eq(shopSettings.branchId, branchId),
          ),
        )
        .limit(1);
      if (!row) return DEFAULT_DTO;
      return {
        shopName: row.shopName || "",
        shopPhone: row.shopPhone || "",
        autoOpenWhatsApp: row.autoOpenWhatsapp,
        messageTemplate: row.messageTemplate || DEFAULT_MESSAGE_TEMPLATE,
        greenApiEnabled: row.greenApiEnabled,
        greenApiInstanceId: row.greenApiInstanceId || "",
        // Never leak the encrypted blob nor the plaintext token to the client.
        // The placeholder lets the UI show "configured" without revealing it.
        greenApiToken: row.greenApiToken ? TOKEN_PLACEHOLDER : "",
        greenApiUrl: row.greenApiUrl || "",
        whatsappCloudEnabled: row.whatsappCloudEnabled,
        whatsappCloudPhoneId: row.whatsappCloudPhoneId || "",
        // Same placeholder treatment as Green API — never leak the real token.
        whatsappCloudToken: row.whatsappCloudToken ? TOKEN_PLACEHOLDER : "",
        whatsappCloudBusinessId: row.whatsappCloudBusinessId || "",
        receiptTemplateName: row.receiptTemplateName || "",
        receiptTemplateLanguage: row.receiptTemplateLanguage || "",
        sendAsPdf: row.sendAsPdf,
        loyaltyEnabled: row.loyaltyEnabled,
        loyaltyPointsPerEgp: Number(row.loyaltyPointsPerEgp ?? 0),
        loyaltyEgpPerPoint: Number(row.loyaltyEgpPerPoint ?? 0),
        receiptLogoSize: clampLogoSize(row.receiptLogoSize),
        receiptFooterText: row.receiptFooterText ?? "",
        receiptLanguage: clampLanguage(row.receiptLanguage),
        receiptShowLoyalty: row.receiptShowLoyalty,
        receiptLogoUrl: row.logoPath ?? "",
        receiptCustomBlocks: normalizeCustomBlocks(row.receiptCustomBlocks),
        receiptBlockOrder: normalizeBlockOrder(
          row.receiptBlockOrder,
          new Set(Object.keys(normalizeCustomBlocks(row.receiptCustomBlocks))),
        ),
        receiptFontFamily: clampFontFamily(row.receiptFontFamily),
        receiptTaxRegistration: row.receiptTaxRegistration ?? "",
        receiptTaxCardNumber: row.receiptTaxCardNumber ?? "",
        receiptSlogan: row.receiptSlogan ?? "",
        receiptReturnPolicy: row.receiptReturnPolicy ?? "",
        receiptAddress: row.receiptAddress ?? "",
        receiptReferencePrefix: row.receiptReferencePrefix ?? "",
        receiptShowAddress: row.receiptShowAddress,
        receiptShowSlogan: row.receiptShowSlogan,
        receiptShowTaxInfo: row.receiptShowTaxInfo,
        receiptShowReturnPolicy: row.receiptShowReturnPolicy,
        receiptBlockAlignments: normalizeBlockAlignments(row.receiptBlockAlignments),
      };
    }),
  );
}

/** Server-only: decrypt and return the real WhatsApp Cloud API token for
 *  outbound Meta Graph calls. Mirrors getGreenApiCredentials(). */
export async function getWhatsAppCloudCredentials(
  tenantId: string,
  branchId: string,
): Promise<{
  enabled: boolean;
  phoneId: string;
  token: string;
  businessId: string;
  sendAsPdf: boolean;
}> {
  return withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(shopSettings)
      .where(
        and(
          eq(shopSettings.tenantId, tenantId),
          eq(shopSettings.branchId, branchId),
        ),
      )
      .limit(1);
    if (!row) {
      return {
        enabled: false,
        phoneId: "",
        token: "",
        businessId: "",
        sendAsPdf: false,
      };
    }
    return {
      enabled: row.whatsappCloudEnabled,
      phoneId: row.whatsappCloudPhoneId || "",
      token: row.whatsappCloudToken ? decryptSecret(row.whatsappCloudToken) : "",
      businessId: row.whatsappCloudBusinessId || "",
      sendAsPdf: row.sendAsPdf,
    };
  });
}

/** Server-only: decrypt and return the real Green API token for outbound API calls. */
export async function getGreenApiCredentials(
  tenantId: string,
  branchId: string,
): Promise<{
  enabled: boolean;
  instanceId: string;
  token: string;
  url: string;
  sendAsPdf: boolean;
}> {
  return withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(shopSettings)
      .where(
        and(
          eq(shopSettings.tenantId, tenantId),
          eq(shopSettings.branchId, branchId),
        ),
      )
      .limit(1);
    if (!row) {
      return { enabled: false, instanceId: "", token: "", url: "", sendAsPdf: false };
    }
    return {
      enabled: row.greenApiEnabled,
      instanceId: row.greenApiInstanceId || "",
      token: row.greenApiToken ? decryptSecret(row.greenApiToken) : "",
      url: row.greenApiUrl || "",
      sendAsPdf: row.sendAsPdf,
    };
  });
}

export async function saveShopSettings(
  tenantId: string,
  branchId: string,
  patch: Partial<ShopSettingsDto>,
): Promise<void> {
  // Every stored logo is the small WebP from normalizeLogo (lib/logo-image),
  // whichever client sent it — resized outside the transaction.
  let normalizedLogo: string | null = null;
  if (patch.receiptLogoUrl !== undefined && patch.receiptLogoUrl) {
    const clean = sanitizeLogoDataUri(patch.receiptLogoUrl);
    if (!clean) throw new LogoImageError("NOT_AN_IMAGE", "الملف مش صورة صالحة");
    normalizedLogo = await normalizeLogoDataUri(clean);
  }
  await withTenant(tenantId, async (tx) => {
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.shopName !== undefined) set.shopName = patch.shopName;
    if (patch.shopPhone !== undefined) set.shopPhone = patch.shopPhone || null;
    if (patch.autoOpenWhatsApp !== undefined)
      set.autoOpenWhatsapp = patch.autoOpenWhatsApp;
    if (patch.messageTemplate !== undefined)
      set.messageTemplate = patch.messageTemplate;
    if (patch.greenApiEnabled !== undefined)
      set.greenApiEnabled = patch.greenApiEnabled;
    if (patch.greenApiInstanceId !== undefined)
      set.greenApiInstanceId = patch.greenApiInstanceId || null;
    if (patch.greenApiToken !== undefined) {
      // Token cycle:
      //  - empty string -> clear stored credential
      //  - placeholder  -> no change (UI didn't touch it)
      //  - anything else -> encrypt and store
      if (patch.greenApiToken === "") {
        set.greenApiToken = null;
      } else if (patch.greenApiToken !== TOKEN_PLACEHOLDER) {
        set.greenApiToken = encryptSecret(patch.greenApiToken);
      }
    }
    if (patch.greenApiUrl !== undefined && patch.greenApiUrl !== TOKEN_PLACEHOLDER) {
      // SEC-03 defence in depth: never persist a non-Green-API destination,
      // whichever caller reaches this repo.
      const raw = (patch.greenApiUrl || "").trim();
      if (!raw) set.greenApiUrl = null;
      else {
        const v = validateGreenApiBaseUrl(raw);
        if (!v.ok) throw new DomainError("INVALID_GREEN_API_URL", 400);
        set.greenApiUrl = v.base;
      }
    }
    if (patch.whatsappCloudEnabled !== undefined)
      set.whatsappCloudEnabled = patch.whatsappCloudEnabled;
    if (patch.whatsappCloudPhoneId !== undefined)
      set.whatsappCloudPhoneId = patch.whatsappCloudPhoneId || null;
    if (patch.whatsappCloudToken !== undefined) {
      // Same cycle as Green API: empty -> clear, placeholder -> no-op,
      // anything else -> encrypt and store.
      if (patch.whatsappCloudToken === "") {
        set.whatsappCloudToken = null;
      } else if (patch.whatsappCloudToken !== TOKEN_PLACEHOLDER) {
        set.whatsappCloudToken = encryptSecret(patch.whatsappCloudToken);
      }
    }
    if (patch.whatsappCloudBusinessId !== undefined)
      set.whatsappCloudBusinessId = patch.whatsappCloudBusinessId || null;
    if (patch.receiptTemplateName !== undefined) {
      const v = patch.receiptTemplateName.trim();
      set.receiptTemplateName = v.length > 0 ? v.slice(0, 120) : null;
    }
    if (patch.receiptTemplateLanguage !== undefined) {
      const v = patch.receiptTemplateLanguage.trim();
      set.receiptTemplateLanguage = v.length > 0 ? v.slice(0, 20) : null;
    }
    if (patch.sendAsPdf !== undefined) set.sendAsPdf = patch.sendAsPdf;
    if (patch.loyaltyEnabled !== undefined)
      set.loyaltyEnabled = patch.loyaltyEnabled;
    if (patch.loyaltyPointsPerEgp !== undefined) {
      // Clamp to a sensible range. >100 points per EGP is almost certainly
      // a typo; <0 is nonsensical.
      const v = Math.max(0, Math.min(100, Number(patch.loyaltyPointsPerEgp)));
      set.loyaltyPointsPerEgp = v.toFixed(4);
    }
    if (patch.loyaltyEgpPerPoint !== undefined) {
      const v = Math.max(0, Math.min(1000, Number(patch.loyaltyEgpPerPoint)));
      set.loyaltyEgpPerPoint = v.toFixed(4);
    }
    if (patch.receiptLogoSize !== undefined)
      set.receiptLogoSize = clampLogoSize(patch.receiptLogoSize);
    if (patch.receiptFooterText !== undefined)
      // Cap to FOOTER_MAX so a runaway paste can't blow up receipt rendering;
      // strip carriage returns so the textarea round-trips cleanly across OSes.
      set.receiptFooterText = String(patch.receiptFooterText)
        .replace(/\r/g, "")
        .slice(0, FOOTER_MAX);
    if (patch.receiptLanguage !== undefined)
      set.receiptLanguage = clampLanguage(patch.receiptLanguage);
    if (patch.receiptShowLoyalty !== undefined)
      set.receiptShowLoyalty = !!patch.receiptShowLoyalty;
    if (patch.receiptLogoUrl !== undefined) {
      // Empty string clears the column → receipt prints no logo. Anything else has to pass the data-URI sanitiser; bad
      // values are dropped silently to avoid a 500 from a malformed paste.
      // Already normalised before the transaction (see below).
      set.logoPath = normalizedLogo;
      // A new logo on a branch whose receipts hide the logo would upload
      // "fine" and never print. Unless this same patch picks a size, show it
      // small (the thermal-friendly size).
      if (normalizedLogo && patch.receiptLogoSize === undefined) {
        set.receiptLogoSize = sql`CASE WHEN ${shopSettings.receiptLogoSize} = 'hidden' THEN 'small' ELSE ${shopSettings.receiptLogoSize} END`;
      }
    }
    // Custom blocks must be written FIRST so the block-order normaliser can
    // see the new IDs in the same transaction. If both fields are present,
    // we use the incoming custom-block map directly; otherwise we look up
    // the stored set so the normaliser still validates "custom:<id>" refs.
    let knownCustomIds: Set<string> | null = null;
    if (patch.receiptCustomBlocks !== undefined) {
      const normalised = normalizeCustomBlocks(patch.receiptCustomBlocks);
      set.receiptCustomBlocks = normalised;
      knownCustomIds = new Set(Object.keys(normalised));
    }
    if (patch.receiptBlockOrder !== undefined) {
      if (!knownCustomIds) {
        const [row] = await tx
          .select({ blocks: shopSettings.receiptCustomBlocks })
          .from(shopSettings)
          .where(
            and(
              eq(shopSettings.tenantId, tenantId),
              eq(shopSettings.branchId, branchId),
            ),
          )
          .limit(1);
        knownCustomIds = new Set(
          Object.keys(normalizeCustomBlocks(row?.blocks ?? {})),
        );
      }
      set.receiptBlockOrder = normalizeBlockOrder(
        patch.receiptBlockOrder,
        knownCustomIds,
      );
    }
    if (patch.receiptFontFamily !== undefined)
      set.receiptFontFamily = clampFontFamily(patch.receiptFontFamily);

    // Receipt identity (0065). Empty string → NULL so a cleared field
    // disappears from the printed receipt entirely. Caps match the
    // /api/settings Zod schema; the renderer handles multiline strings.
    const cleanIdentity = (v: unknown, max: number): string | null => {
      if (typeof v !== "string") return null;
      const trimmed = v.replace(/\r/g, "").trim();
      if (trimmed.length === 0) return null;
      return trimmed.slice(0, max);
    };
    if (patch.receiptTaxRegistration !== undefined)
      set.receiptTaxRegistration = cleanIdentity(patch.receiptTaxRegistration, 80);
    if (patch.receiptTaxCardNumber !== undefined)
      set.receiptTaxCardNumber = cleanIdentity(patch.receiptTaxCardNumber, 80);
    if (patch.receiptSlogan !== undefined)
      set.receiptSlogan = cleanIdentity(patch.receiptSlogan, 200);
    if (patch.receiptReturnPolicy !== undefined)
      set.receiptReturnPolicy = cleanIdentity(patch.receiptReturnPolicy, 500);
    if (patch.receiptAddress !== undefined)
      set.receiptAddress = cleanIdentity(patch.receiptAddress, 200);
    if (patch.receiptReferencePrefix !== undefined) {
      const raw = typeof patch.receiptReferencePrefix === "string"
        ? patch.receiptReferencePrefix.replace(/[^A-Za-z0-9-]/g, "").toUpperCase().slice(0, 8)
        : "";
      set.receiptReferencePrefix = raw.length > 0 ? raw : null;
    }
    // Visibility toggles (0066) — store as-is; `!!v` keeps the write honest
    // when a non-boolean sneaks through the client despite the zod schema.
    if (patch.receiptShowAddress !== undefined)
      set.receiptShowAddress = !!patch.receiptShowAddress;
    if (patch.receiptShowSlogan !== undefined)
      set.receiptShowSlogan = !!patch.receiptShowSlogan;
    if (patch.receiptShowTaxInfo !== undefined)
      set.receiptShowTaxInfo = !!patch.receiptShowTaxInfo;
    if (patch.receiptShowReturnPolicy !== undefined)
      set.receiptShowReturnPolicy = !!patch.receiptShowReturnPolicy;
    if (patch.receiptBlockAlignments !== undefined) {
      // Normaliser drops unknown row keys and redundant centres — store
      // only the non-default entries so the column stays small.
      set.receiptBlockAlignments = normalizeBlockAlignments(
        patch.receiptBlockAlignments,
      );
    }

    await tx
      .update(shopSettings)
      .set(set)
      .where(
        and(
          eq(shopSettings.tenantId, tenantId),
          eq(shopSettings.branchId, branchId),
        ),
      );

    // Mirror shopName → tenants.name on the PRIMARY branch only. The home
    // dashboard greeting (both web `Greeting.tsx` and mobile `index.tsx`)
    // reads the tenant name when the user is the owner; without this mirror
    // the greeting kept the signup-time name forever even after the owner
    // renamed their store in Settings → Store Information. Non-primary
    // branches intentionally stay local: a secondary branch's shop_settings
    // row can carry a per-branch display name without re-labelling the
    // tenant everywhere else (reports, admin, receipts for other branches).
    if (patch.shopName !== undefined) {
      const trimmed = patch.shopName.trim();
      if (trimmed.length > 0) {
        const [primary] = await tx
          .select({ isPrimary: branches.isPrimary })
          .from(branches)
          .where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId)))
          .limit(1);
        if (primary?.isPrimary) {
          await tx
            .update(tenants)
            .set({ name: trimmed.slice(0, 120) })
            .where(eq(tenants.id, tenantId));
        }
      }
    }
  });
  // Co-located bust: the only place that mutates settings is also the only
  // place that knows what to drop from cache.
  await cacheDel(settingsKey(tenantId, branchId));
}
