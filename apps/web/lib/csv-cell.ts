// One CSV cell encoder for every export (SEC-28: CSV / spreadsheet formula
// injection). Pure and client-safe (used by browser-side downloads too).
//
// Spreadsheet apps evaluate a cell whose text starts with = + - @ (and TAB /
// CR, which Excel strips before parsing) as a formula — even when the cell is
// quoted. A customer or product name like `=HYPERLINK("http://x","click")`
// would run in the owner's Excel. Such text is prefixed with a single quote
// (OWASP "CSV Injection" guidance), which every major spreadsheet shows as
// literal text. Plain numbers ("-12.5", "+20") are left alone so negative
// amounts stay numeric.

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function neutraliseFormula(s: string): string {
  if (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s)) return `'${s}`;
  return s;
}

/** Encode one value as an RFC 4180 CSV cell with formula neutralisation. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  const s = neutraliseFormula(String(value));
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
