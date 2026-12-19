import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";

/**
 * Receipt logo normaliser (owner request 2026-12-19): whatever the owner
 * uploads (JPG, PNG, WebP, SVG, a phone photo), what we store is ONE small
 * WebP — empty borders trimmed, longest edge ≤ LOGO_MAX_EDGE px, typically
 * 5–25 KB. Every save path (mobile upload, web designer PATCH) goes through
 * here, so nothing large or odd ever reaches shop_settings.logo_path.
 *
 * pdf-lib cannot embed WebP, so PDFs ask logoForPdf() for a PNG copy.
 */

/** Longest edge of the stored logo. An 80 mm thermal head is 576 dots wide;
 *  the logo prints at most ~40 % of that. */
export const LOGO_MAX_EDGE = 320;
/** Smallest source we accept — anything below prints as mush. */
export const LOGO_MIN_EDGE = 64;
/** Hard ceiling on what we store (base64 of this stays tiny). */
const LOGO_STORED_MAX_BYTES = 60 * 1024;
/** Decompression-bomb guard: refuse sources above ~40 MP. */
const MAX_INPUT_PIXELS = 40_000_000;

export class LogoImageError extends Error {
  constructor(
    public readonly code: "NOT_AN_IMAGE" | "TOO_SMALL" | "TOO_LARGE",
    message: string,
  ) {
    super(message);
  }
}

export interface NormalizedLogo {
  dataUri: string;
  bytes: number;
  width: number;
  height: number;
}

export async function normalizeLogo(input: Buffer): Promise<NormalizedLogo> {
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new LogoImageError("NOT_AN_IMAGE", "الملف مش صورة صالحة");
  }
  if (!meta.width || !meta.height) {
    throw new LogoImageError("NOT_AN_IMAGE", "الملف مش صورة صالحة");
  }
  if (Math.max(meta.width, meta.height) < LOGO_MIN_EDGE) {
    throw new LogoImageError(
      "TOO_SMALL",
      `الشعار صغير جداً — أقل مقاس ${LOGO_MIN_EDGE}×${LOGO_MIN_EDGE} بكسل`,
    );
  }

  // Auto-orient, then trim the flat border colour (white or transparent
  // margins are most of a typical logo file). A flat single-colour image
  // makes trim throw — keep the untrimmed one then.
  const oriented = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .toBuffer();
  let base = oriented;
  try {
    base = await sharp(oriented).trim({ threshold: 12 }).toBuffer();
  } catch {
    /* nothing to trim */
  }

  for (const quality of [82, 70, 55]) {
    const { data, info } = await sharp(base)
      .resize(LOGO_MAX_EDGE, LOGO_MAX_EDGE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality, alphaQuality: 90, effort: 5 })
      .toBuffer({ resolveWithObject: true });
    if (data.byteLength <= LOGO_STORED_MAX_BYTES) {
      return {
        dataUri: `data:image/webp;base64,${data.toString("base64")}`,
        bytes: data.byteLength,
        width: info.width,
        height: info.height,
      };
    }
  }
  throw new LogoImageError("TOO_LARGE", "الشعار معقّد جداً — جرّب صورة أبسط بخلفية سادة");
}

/** Decode a stored logo data URI to its raw bytes, or null. */
export function logoBytesOf(uri: string | null | undefined): Buffer | null {
  if (!uri) return null;
  const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(uri);
  return m ? Buffer.from(m[1]!, "base64") : null;
}

/** Normalise a data URI (any image type) — used by the settings save path. */
export async function normalizeLogoDataUri(uri: string): Promise<string> {
  const bytes = logoBytesOf(uri);
  if (!bytes) throw new LogoImageError("NOT_AN_IMAGE", "الملف مش صورة صالحة");
  // Already in spec (the web designer re-sends the stored logo with every
  // settings save): keep it byte-for-byte instead of re-encoding it again.
  if (/^data:image\/webp;/i.test(uri) && bytes.byteLength <= LOGO_STORED_MAX_BYTES) {
    const meta = await sharp(bytes).metadata().catch(() => null);
    if (meta?.format === "webp" && meta.width && meta.height &&
        Math.max(meta.width, meta.height) <= LOGO_MAX_EDGE) {
      return uri;
    }
  }
  return (await normalizeLogo(bytes)).dataUri;
}

const pdfCache = new Map<string, Uint8Array>();

/**
 * PNG/JPEG bytes pdf-lib can embed. PNG and JPEG pass through; anything
 * else (WebP, legacy SVG) is rasterised to PNG once and cached per logo.
 */
export async function logoForPdf(
  uri: string | null | undefined,
): Promise<{ kind: "png" | "jpg"; bytes: Uint8Array } | null> {
  if (!uri) return null;
  const head = /^data:image\/([a-z0-9.+-]+);base64,/i.exec(uri)?.[1]?.toLowerCase();
  const bytes = logoBytesOf(uri);
  if (!head || !bytes) return null;
  if (head === "png") return { kind: "png", bytes: new Uint8Array(bytes) };
  if (head === "jpeg" || head === "jpg") return { kind: "jpg", bytes: new Uint8Array(bytes) };
  const key = createHash("sha256").update(bytes).digest("hex");
  const hit = pdfCache.get(key);
  if (hit) return { kind: "png", bytes: hit };
  try {
    const png = new Uint8Array(await sharp(bytes).png().toBuffer());
    if (pdfCache.size > 200) pdfCache.clear();
    pdfCache.set(key, png);
    return { kind: "png", bytes: png };
  } catch {
    return null;
  }
}
