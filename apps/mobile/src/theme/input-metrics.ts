/**
 * Fixed-height TextInputs (the ± stepper quantity boxes, compact table cells)
 * and why they clipped their digits on Android (field report, inventory count
 * + purchase-order sheets: only the top of "11" / "1" was visible).
 *
 * Three Android-only effects stack up inside a box with a fixed `height`:
 *  1. EditText draws its own vertical padding (~10–13dp top and bottom from the
 *     Material background) unless `paddingVertical` is set explicitly.
 *  2. `includeFontPadding` (default true) sizes the line from the font's
 *     bounding box, not from its ascent/descent — more extra room on top.
 *  3. Cairo, the app font, has a tall line box: hhea ascent 1303 + descent 571
 *     per 1000 em = 1.874 × fontSize (checked in Cairo_700Bold.ttf). A 24pt
 *     value needs ~45dp before any padding.
 * A 44dp box minus ~22dp of padding leaves ~22dp for a 45dp line, so the
 * glyphs were cut. iOS's UITextField has no default vertical padding and
 * centres the line itself, which is why the same screens looked fine there.
 *
 * Pure (types only) so `node --test` can load it.
 */
import type { TextStyle } from "react-native";

/** Cairo's ascent + descent in em (hhea 1303 / -571, unitsPerEm 1000). */
export const CAIRO_LINE_RATIO = 1.874;

/**
 * The resets every fixed-height single-line TextInput needs on Android. All
 * three are no-ops on iOS (`includeFontPadding` / `textAlignVertical` are
 * Android-only props; iOS inputs have no default vertical padding).
 */
export const ANDROID_INPUT_RESET = {
  paddingVertical: 0,
  paddingTop: 0,
  paddingBottom: 0,
  includeFontPadding: false,
  textAlignVertical: "center",
} as const satisfies TextStyle;

/** The largest font size whose Cairo line fits inside `height` (minus borders). */
export function maxFontSizeFor(height: number, borderWidth = 1): number {
  return Math.floor((height - 2 * borderWidth) / CAIRO_LINE_RATIO);
}

/**
 * Style for a fixed-height single-line input: the Android resets above, the
 * height, and a font size clamped so Cairo's line box fits inside the box.
 * Use it for every ± stepper quantity box so the clip cannot come back one
 * screen at a time.
 */
export function fixedHeightInput(
  height: number,
  fontSize: number,
  borderWidth = 1,
): TextStyle & { height: number; fontSize: number } {
  return {
    ...ANDROID_INPUT_RESET,
    height,
    fontSize: Math.min(fontSize, maxFontSizeFor(height, borderWidth)),
  };
}
