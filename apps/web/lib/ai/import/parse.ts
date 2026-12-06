import { inflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";

/**
 * F10.1 — File → normalised sheet representation.
 *
 * `ParsedSheet` is deliberately minimal: an ordered list of column names and
 * a parallel list of row objects keyed by header. Downstream the entity
 * adapter consumes this and doesn't care whether the source was CSV or XLSX.
 *
 * SECURITY (SEC-05 — this parses untrusted uploads):
 *   • `xlsx` is SheetJS 0.20.3 from the SheetJS CDN (pinned by URL +
 *     integrity in package.json / package-lock.json). The npm-registry 0.18.5
 *     build has prototype-pollution (GHSA-4r6h-8v6p-xvw6) and ReDoS
 *     (GHSA-5pgg-2g8v-p4x9) advisories with no npm fix.
 *   • `maxBytes` is enforced at parse time.
 *   • Spreadsheet uploads must be a real ZIP (xlsx) or OLE2 (xls) container —
 *     SheetJS's HTML / XML / text sniffers are never reached.
 *   • ZIP containers are pre-inflated with a hard budget on entry count and
 *     total inflated bytes (zip-bomb guard) before SheetJS sees them.
 *   • The sheet range is clamped to the cells that actually exist (an
 *     inflated `<dimension>` cannot make us iterate a million empty rows),
 *     then rows > `maxRows` and columns > `maxColumns` are refused.
 *   • Headers that name Object.prototype internals (`__proto__`,
 *     `constructor`, `prototype`) are refused — rows are keyed by header.
 *   • We refuse files whose first worksheet has more than `maxRows` rows
 *     to bound memory / Gemini context.
 *   • Formula cells are read as their CALCULATED value (xlsx `cellText` /
 *     `cellValue` output). Raw formula strings are NOT exposed — they could
 *     contain external-reference / command-injection payloads for Excel
 *     itself, but that's downstream; we just want display values.
 */

export interface ParsedSheet {
  /** Source filename, normalised (basename only). */
  fileName: string;
  /** Lowercased extension, no leading dot. */
  format: "csv" | "xlsx";
  /** Ordered list of column headers in the order they appeared. */
  columns: string[];
  /** One entry per data row. Values are strings (Excel numbers → string). */
  rows: Array<Record<string, string>>;
  /** Rows AFTER the header that were skipped because they were entirely blank. */
  blankRowCount: number;
  /** Diagnostic — for XLSX this is the picked sheet name. */
  sourceSheet?: string;
}

export interface ParseOptions {
  maxBytes?: number;
  maxRows?: number;
  maxColumns?: number;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB — well above a realistic product import
const DEFAULT_MAX_ROWS = 5_000;
/** A product sheet has ~10–40 columns; 200 is generous and bounds rows × cols. */
const DEFAULT_MAX_COLUMNS = 200;
/** ZIP (xlsx) container limits, checked before SheetJS inflates anything. */
const MAX_ZIP_ENTRIES = 1_000;
const MAX_ZIP_INFLATED_BYTES = 64 * 1024 * 1024; // 64 MiB across all entries

/** Header names that would collide with Object.prototype internals when used
 *  as row keys. Compared case-insensitively after trimming. */
const FORBIDDEN_HEADERS = new Set(["__proto__", "constructor", "prototype"]);

export class ParseError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ParseError";
    this.code = code;
  }
}

/* ───────────────────────── format detection ───────────────────────────── */

export type SupportedMime =
  | "text/csv"
  | "application/vnd.ms-excel"
  | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const EXT_MIME: Record<string, SupportedMime> = {
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
};

export function detectFormat(filename: string, mimeHint?: string): "csv" | "xlsx" {
  const ext = (filename.split(".").pop() ?? "").toLowerCase();
  if (ext === "csv") return "csv";
  if (ext === "xlsx" || ext === "xls") return "xlsx";
  // Fall back to MIME when extension is ambiguous.
  const m = (mimeHint ?? "").toLowerCase();
  if (m.includes("csv")) return "csv";
  if (m.includes("spreadsheet") || m.includes("excel")) return "xlsx";
  throw new ParseError("UNSUPPORTED_FORMAT", `Cannot determine format for "${filename}"`);
}

/** Validate a MIME/extension pair up front so the ingest route rejects
 *  invalid uploads before any parsing happens. */
export function validateUpload(opts: {
  fileName: string;
  mimeType: string;
  byteLength: number;
  maxBytes?: number;
}): { format: "csv" | "xlsx" } {
  const cap = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  if (opts.byteLength > cap) {
    throw new ParseError("FILE_TOO_LARGE", `File exceeds ${cap} bytes`);
  }
  if (opts.byteLength <= 0) {
    throw new ParseError("EMPTY_FILE", "Uploaded file is empty");
  }
  const format = detectFormat(opts.fileName, opts.mimeType);
  // MIME must match extension family (prevents ".xlsx" smuggling an EXE).
  const expected = EXT_MIME[format === "csv" ? "csv" : "xlsx"];
  const normalisedMime = opts.mimeType.toLowerCase().split(";")[0]!.trim();
  // Browsers vary — accept any CSV/XLSX-adjacent MIME when the extension is
  // trusted. We only hard-reject non-spreadsheet/non-text types.
  const okExtensionMimePair =
    (format === "csv" && (normalisedMime.includes("csv") || normalisedMime.includes("text/plain") || normalisedMime === "")) ||
    (format === "xlsx" && (normalisedMime.includes("spreadsheet") || normalisedMime.includes("excel") || normalisedMime === "application/octet-stream" || normalisedMime === ""));
  if (!okExtensionMimePair) {
    throw new ParseError(
      "MIME_MISMATCH",
      `Extension suggests ${format} but MIME is "${normalisedMime}"`,
    );
  }
  void expected;
  return { format };
}

/* ───────────────────────── CSV parse ──────────────────────────────────── */

/**
 * CSV splitter — handles quoted values, escaped quotes, and UTF-8 BOM.
 * Kept inline rather than reusing `lib/csvImport.splitCsvLine` so this
 * module is import-pipeline-specific.
 */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ",") {
        out.push(cur);
        cur = "";
      } else cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function parseCsvBuffer(
  buffer: Buffer,
  fileName: string,
  opts: ParseOptions = {},
): ParsedSheet {
  const maxRows = opts.maxRows ?? DEFAULT_MAX_ROWS;
  const maxColumns = opts.maxColumns ?? DEFAULT_MAX_COLUMNS;
  const text = buffer.toString("utf8").replace(/^﻿/, "");
  if (!text.trim()) throw new ParseError("EMPTY_FILE", "CSV has no content");

  const lines = text.split(/\r?\n/);
  const rawHeaders = lines[0] ? splitCsvLine(lines[0]).map((s) => s.trim()) : [];
  if (rawHeaders.length === 0 || rawHeaders.every((h) => !h)) {
    throw new ParseError("MISSING_HEADERS", "CSV has no header row");
  }
  assertColumnCount(rawHeaders.length, maxColumns);
  assertSafeHeaders(rawHeaders);
  const columns = dedupeHeaders(rawHeaders);

  const rows: Array<Record<string, string>> = [];
  let blank = 0;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line || !line.trim()) {
      blank++;
      continue;
    }
    const cells = splitCsvLine(line);
    const row: Record<string, string> = {};
    columns.forEach((h, idx) => {
      row[h] = (cells[idx] ?? "").trim();
    });
    rows.push(row);
    if (rows.length > maxRows) {
      throw new ParseError("TOO_MANY_ROWS", `CSV exceeds ${maxRows} rows`);
    }
  }

  return {
    fileName: basename(fileName),
    format: "csv",
    columns,
    rows,
    blankRowCount: blank,
  };
}

/* ───────────────────────── XLSX parse ────────────────────────────────── */

export function parseXlsxBuffer(
  buffer: Buffer,
  fileName: string,
  opts: ParseOptions = {},
): ParsedSheet {
  const maxRows = opts.maxRows ?? DEFAULT_MAX_ROWS;
  const maxColumns = opts.maxColumns ?? DEFAULT_MAX_COLUMNS;
  const container = sniffSpreadsheetContainer(buffer);
  if (container === "zip") assertZipWithinBudget(buffer);
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, {
      type: "buffer",
      cellDates: false,
      cellFormula: false,
      cellHTML: false,
    });
  } catch (e) {
    throw new ParseError("PARSE_FAILED", e instanceof Error ? e.message : String(e));
  }
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new ParseError("NO_SHEETS", "XLSX contains no worksheets");
  if (!Object.prototype.hasOwnProperty.call(workbook.Sheets, sheetName)) {
    throw new ParseError("NO_SHEETS", "XLSX first worksheet is missing");
  }
  const sheet = workbook.Sheets[sheetName]!;
  clampSheetRange(sheet, maxRows, maxColumns);

  // Convert to array-of-arrays so we can grab headers + rows deterministically.
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    blankrows: false,
    defval: "",
    raw: false, // formatted strings; numbers become their display form
  });
  if (matrix.length === 0) throw new ParseError("EMPTY_FILE", "Worksheet is empty");

  const rawHeaders = (matrix[0] as unknown[]).map((h) => String(h ?? "").trim());
  if (rawHeaders.length === 0 || rawHeaders.every((h) => !h)) {
    throw new ParseError("MISSING_HEADERS", "First row is blank — expected headers");
  }
  assertColumnCount(rawHeaders.length, maxColumns);
  assertSafeHeaders(rawHeaders);
  const columns = dedupeHeaders(rawHeaders);

  const rows: Array<Record<string, string>> = [];
  let blank = 0;
  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i] as unknown[];
    const hasValue = cells.some((c) => String(c ?? "").trim() !== "");
    if (!hasValue) {
      blank++;
      continue;
    }
    const row: Record<string, string> = {};
    columns.forEach((h, idx) => {
      row[h] = String(cells[idx] ?? "").trim();
    });
    rows.push(row);
    if (rows.length > maxRows) {
      throw new ParseError("TOO_MANY_ROWS", `XLSX exceeds ${maxRows} rows`);
    }
  }

  return {
    fileName: basename(fileName),
    format: "xlsx",
    columns,
    rows,
    blankRowCount: blank,
    sourceSheet: sheetName,
  };
}

/* ───────────────────────── entry point ───────────────────────────────── */

export function parseBuffer(opts: {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  maxBytes?: number;
  maxRows?: number;
  maxColumns?: number;
}): ParsedSheet {
  const { format } = validateUpload({
    fileName: opts.fileName,
    mimeType: opts.mimeType,
    byteLength: opts.buffer.length,
    maxBytes: opts.maxBytes,
  });
  const limits = { maxRows: opts.maxRows, maxColumns: opts.maxColumns };
  return format === "csv"
    ? parseCsvBuffer(opts.buffer, opts.fileName, limits)
    : parseXlsxBuffer(opts.buffer, opts.fileName, limits);
}

/* ───────────────────────── helpers ──────────────────────────────────── */

function basename(p: string): string {
  // Strip any directory component so a smuggled path like "../etc/passwd"
  // never flows into logs. (Defence in depth; the upload route ought to
  // reject non-basename filenames too.)
  return p.replace(/^.*[\/\\]/, "").slice(0, 200);
}

function dedupeHeaders(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((h) => {
    const key = h || "(blank)";
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n === 0 ? key : `${key} (${n + 1})`;
  });
}

function assertColumnCount(count: number, maxColumns: number): void {
  if (count > maxColumns) {
    throw new ParseError("TOO_MANY_COLUMNS", `Sheet exceeds ${maxColumns} columns`);
  }
}

function assertSafeHeaders(headers: string[]): void {
  for (const h of headers) {
    if (FORBIDDEN_HEADERS.has(h.trim().toLowerCase())) {
      throw new ParseError("INVALID_HEADER", `Header "${h.slice(0, 40)}" is not allowed`);
    }
  }
}

/* ───────────────────────── container guards ─────────────────────────── */

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function startsWith(buf: Buffer, magic: number[]): boolean {
  if (buf.length < magic.length) return false;
  return magic.every((b, i) => buf[i] === b);
}

/** Only real spreadsheet containers reach SheetJS: an Office Open XML ZIP
 *  (.xlsx) or an OLE2 compound file (.xls). Anything else — HTML, XML,
 *  SYLK, plain text renamed to .xlsx/.xls — is refused, so SheetJS's
 *  text-format sniffers are never exercised on untrusted input. */
function sniffSpreadsheetContainer(buf: Buffer): "zip" | "ole2" {
  if (startsWith(buf, ZIP_MAGIC)) return "zip";
  if (startsWith(buf, OLE2_MAGIC)) return "ole2";
  throw new ParseError(
    "UNSUPPORTED_FORMAT",
    "Spreadsheet is not an .xlsx or .xls file (export it as CSV instead)",
  );
}

/**
 * Zip-bomb guard. Walks the ZIP exactly the way SheetJS's reader does (EOCD
 * found by a backwards scan, central-directory entry → local header → raw
 * deflate stream from the local data start) and inflates every entry with a
 * shared output budget. SheetJS inflates each stream to its end regardless of
 * the declared sizes, so the declared sizes are not trusted here either.
 */
function assertZipWithinBudget(buf: Buffer): void {
  const bad = (why: string): never => {
    throw new ParseError("PARSE_FAILED", `Malformed XLSX container (${why})`);
  };
  const u16 = (o: number) => (o >= 0 && o + 2 <= buf.length ? buf.readUInt16LE(o) : bad("bounds"));
  const u32 = (o: number) => (o >= 0 && o + 4 <= buf.length ? buf.readUInt32LE(o) : bad("bounds"));

  let eocd = buf.length - 4;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) bad("no end of central directory");
  const entries = u16(eocd + 10);
  if (entries > MAX_ZIP_ENTRIES) {
    throw new ParseError("ARCHIVE_TOO_LARGE", `XLSX has more than ${MAX_ZIP_ENTRIES} parts`);
  }
  let cd = u32(eocd + 16);
  let budget = MAX_ZIP_INFLATED_BYTES;
  for (let i = 0; i < entries; i++) {
    const nameLen = u16(cd + 28);
    const extraLen = u16(cd + 30);
    const commentLen = u16(cd + 32);
    const local = u32(cd + 42);
    cd += 46 + nameLen + extraLen + commentLen;

    if (u32(local) !== 0x04034b50) bad("bad local header");
    const method = u16(local + 8);
    const dataStart = local + 30 + u16(local + 26) + u16(local + 28);
    if (dataStart > buf.length) bad("bounds");
    if (method === 0) {
      budget -= Math.min(u32(local + 18), buf.length - dataStart);
    } else if (method === 8) {
      let out: Buffer;
      try {
        out = inflateRawSync(buf.subarray(dataStart), { maxOutputLength: Math.max(budget, 1) });
      } catch (e) {
        if (e instanceof RangeError) {
          throw new ParseError("ARCHIVE_TOO_LARGE", "XLSX expands beyond the allowed size");
        }
        return bad("corrupt deflate stream");
      }
      budget -= out.length;
    } else {
      bad(`compression method ${method}`);
    }
    if (budget < 0) {
      throw new ParseError("ARCHIVE_TOO_LARGE", "XLSX expands beyond the allowed size");
    }
  }
}

/**
 * Clamp the sheet's `!ref` to the cells that really exist. A crafted (or just
 * sloppy) `<dimension ref="A1:XFD1048576">` would otherwise make
 * `sheet_to_json` walk billions of empty cells. The range START is kept, so
 * output is identical for any sheet whose declared range matches its data.
 */
function clampSheetRange(sheet: XLSX.WorkSheet, maxRows: number, maxColumns: number): void {
  const ref = sheet["!ref"];
  if (!ref) return;
  const range = XLSX.utils.decode_range(ref);
  let maxR = -1;
  let maxC = -1;
  const dense = (sheet as { "!data"?: unknown[][] })["!data"];
  if (Array.isArray(dense)) {
    dense.forEach((row, r) => {
      if (!row) return;
      maxR = Math.max(maxR, r);
      maxC = Math.max(maxC, row.length - 1);
    });
  } else {
    for (const key of Object.keys(sheet)) {
      if (key.charCodeAt(0) === 33 /* "!" */) continue;
      const cell = XLSX.utils.decode_cell(key);
      if (cell.r > maxR) maxR = cell.r;
      if (cell.c > maxC) maxC = cell.c;
    }
  }
  if (maxR < 0 || maxC < 0) return; // no cells — handled as EMPTY_FILE later
  range.e.r = Math.min(range.e.r, maxR);
  range.e.c = Math.min(range.e.c, maxC);
  if (range.e.r < range.s.r || range.e.c < range.s.c) return;
  // +1 header row, and the logical (non-blank) row check still runs later.
  if (range.e.r - range.s.r > maxRows * 2) {
    throw new ParseError("TOO_MANY_ROWS", `XLSX exceeds ${maxRows} rows`);
  }
  assertColumnCount(range.e.c - range.s.c + 1, maxColumns);
  sheet["!ref"] = XLSX.utils.encode_range(range);
}
