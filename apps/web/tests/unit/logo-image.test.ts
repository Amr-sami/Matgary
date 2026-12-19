// Receipt logos are normalised server-side to a small WebP (owner request
// 2026-12-19): any JPG/PNG/WebP in, ≤ 320 px trimmed WebP out.
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import sharp from "sharp";
import { LogoImageError, logoForPdf, normalizeLogo, normalizeLogoDataUri } from "@/lib/logo-image";

const solidWithBorder = async (w: number, h: number, format: "png" | "jpeg") => {
  // A dark 60 % box centred on a white canvas: trim should cut the margins.
  const inner = await sharp({ create: { width: Math.round(w * 0.6), height: Math.round(h * 0.6), channels: 3, background: "#123456" } }).png().toBuffer();
  return sharp({ create: { width: w, height: h, channels: 3, background: "#ffffff" } })
    .composite([{ input: inner, gravity: "centre" }])
    [format]()
    .toBuffer();
};

describe("normalizeLogo", () => {
  it("a 2000×1200 JPEG becomes a trimmed ≤320 px WebP of a few KB", async () => {
    const out = await normalizeLogo(await solidWithBorder(2000, 1200, "jpeg"));
    expect(out.dataUri.startsWith("data:image/webp;base64,")).toBe(true);
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(320);
    expect(out.width / out.height).toBeCloseTo(2000 / 1200, 1);
    expect(out.bytes).toBeLessThan(20 * 1024);
  });

  it("a transparent PNG is trimmed to its content and keeps alpha inside it", async () => {
    const red = await sharp({ create: { width: 150, height: 200, channels: 4, background: "#e11" } }).png().toBuffer();
    // Two boxes with a transparent gap between them, on a big transparent canvas.
    const png = await sharp({ create: { width: 1000, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: red, left: 300, top: 300 }, { input: red, left: 550, top: 300 }])
      .png().toBuffer();
    const out = await normalizeLogo(png);
    const meta = await sharp(Buffer.from(out.dataUri.split(",")[1]!, "base64")).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.hasAlpha).toBe(true);
    // Content is 400×200 → no upscale, margins gone.
    expect([out.width, out.height]).toEqual([320, 160]);
  });

  it("refuses images under 64 px and non-images", async () => {
    const tiny = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#000" } }).png().toBuffer();
    await expect(normalizeLogo(tiny)).rejects.toMatchObject({ code: "TOO_SMALL" });
    await expect(normalizeLogo(Buffer.from("not an image at all"))).rejects.toBeInstanceOf(LogoImageError);
  });

  it("an already-normalised WebP passes through unchanged; PDFs get a PNG", async () => {
    const first = await normalizeLogo(await solidWithBorder(1000, 1000, "png"));
    expect(await normalizeLogoDataUri(first.dataUri)).toBe(first.dataUri);
    const pdf = await logoForPdf(first.dataUri);
    expect(pdf?.kind).toBe("png");
    expect((await sharp(Buffer.from(pdf!.bytes)).metadata()).format).toBe("png");
  });
});
