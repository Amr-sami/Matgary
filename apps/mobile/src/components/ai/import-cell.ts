/**
 * What an edited AI-import cell sends. Numeric columns go through the shared
 * parser (@/lib/number-field): Arabic/Persian digits and the decimal comma
 * are read the same way as every other mobile field, and an integer column
 * given "2.7" is an ERROR (it used to be truncated to 2 silently).
 *
 * An unparseable entry is sent as the raw text so the server's adapter
 * (lib/ai/import/adapters/products.ts) marks the row invalid as before; the
 * cell additionally shows the reason inline. Pure — node-testable.
 */
import { parseNumberField, type NumberFieldRules, type NumberParse } from "../../lib/number-field";

export type ImportCellType = "integer" | "money" | "number" | string;

export function importCellRules(type: ImportCellType): NumberFieldRules | null {
  if (type === "integer") return { kind: "integer", optional: true };
  if (type === "money") return { kind: "money", optional: true };
  // Generic numeric column: no storage rule is known here, so only the
  // format is checked (up to 6 decimals — nothing is rounded).
  if (type === "number") return { kind: "decimal", decimals: 6, optional: true };
  return null;
}

export function importCellValue(
  text: string,
  type: ImportCellType,
): { value: string | number | null; parse: NumberParse | null } {
  if (text.trim() === "") return { value: null, parse: null };
  const rules = importCellRules(type);
  if (!rules) return { value: text, parse: null };
  const parse = parseNumberField(text, rules);
  if (!parse.ok) return { value: text, parse };
  return { value: parse.value, parse };
}
