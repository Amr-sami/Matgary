/**
 * SEC-05 — spreadsheet import hardening.
 *
 * 1. Golden tests: the parsed output of small synthetic workbooks / CSVs
 *    generated in-test. The expected values were recorded with the previous
 *    parser (xlsx 0.18.5 from npm) and are byte-identical under SheetJS 0.20.3
 *    (CDN build), so the upgrade does not change what an import sees.
 * 2. Malicious inputs: prototype-pollution header keys, zip bombs, inflated
 *    sheet dimensions, too many rows / columns, deeply nested formulas,
 *    non-spreadsheet payloads renamed to .xlsx / .xls.
 */
import { deflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import { afterEach, describe, expect, it } from "vitest";

import { parseBuffer, parseCsvBuffer, parseXlsxBuffer } from "@/lib/ai/import/parse";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function book(sheets: Array<[string, XLSX.WorkSheet]>, bookType: XLSX.BookType = "xlsx"): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, ws] of sheets) XLSX.utils.book_append_sheet(wb, ws, name);
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType }));
}

/** The mixed-type fixture: formats, booleans, dates, Arabic, padding,
 *  duplicate + blank headers, a blank row, a formula with a cached value,
 *  and a second sheet that must be ignored. */
function mixedSheet(): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet([
    [" SKU ", "الاسم", "Price", "Price", "", "Active", "When", "Pct", "Big", "Frac"],
    ["A-1", "قميص قطن", 1234.5, 99, "x", true, 45292, 0.15, 12345678901234, 0.1 + 0.2],
    [],
    ["", "", "", "", "", "", "", "", "", ""],
    ["A-2", "  padded  ", -3, 0, "", false, 45293.5, 1, 7, 1 / 3],
  ]);
  ws["C2"]!.z = "#,##0.00";
  ws["G2"]!.z = "yyyy-mm-dd";
  ws["H2"]!.z = "0%";
  ws["G5"]!.z = "yyyy-mm-dd hh:mm";
  ws["J2"]!.z = "0.00";
  ws["D5"] = { t: "n", v: 6, f: "SUM(1,2,3)" };
  return ws;
}

const MIXED_GOLDEN = {
  columns: ["SKU", "الاسم", "Price", "Price (2)", "(blank)", "Active", "When", "Pct", "Big", "Frac"],
  rows: [
    {
      SKU: "A-1",
      الاسم: "قميص قطن",
      Price: "1,234.50",
      "Price (2)": "99",
      "(blank)": "x",
      Active: "TRUE",
      When: "2024-01-01",
      Pct: "15%",
      Big: "1.23457E+13",
      Frac: "0.30",
    },
    {
      SKU: "A-2",
      الاسم: "padded",
      Price: "-3",
      "Price (2)": "6",
      "(blank)": "",
      Active: "FALSE",
      When: "2024-01-02 12:00",
      Pct: "1",
      Big: "7",
      Frac: "0.333333333",
    },
  ],
  blankRowCount: 1,
  sourceSheet: "First",
};

afterEach(() => {
  // Every test must leave Object.prototype untouched.
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
});

/* ───────────────────────── golden ─────────────────────────────────── */

describe("golden output (unchanged by the SheetJS 0.20.3 upgrade)", () => {
  it("basic product sheet", () => {
    const buf = book([
      [
        "Products",
        XLSX.utils.aoa_to_sheet([
          ["SKU", "Name", "Sale Price", "Quantity"],
          ["T1", "Shirt", 3000, 5],
          ["T2", "Pants", 2500.5, 0],
        ]),
      ],
    ]);
    const sheet = parseBuffer({ buffer: buf, fileName: "dir/p.xlsx", mimeType: XLSX_MIME });
    expect(sheet).toEqual({
      fileName: "p.xlsx",
      format: "xlsx",
      columns: ["SKU", "Name", "Sale Price", "Quantity"],
      rows: [
        { SKU: "T1", Name: "Shirt", "Sale Price": "3000", Quantity: "5" },
        { SKU: "T2", Name: "Pants", "Sale Price": "2500.5", Quantity: "0" },
      ],
      blankRowCount: 0,
      sourceSheet: "Products",
    });
  });

  it("mixed types, formats, Arabic, duplicate/blank headers (xlsx)", () => {
    const buf = book([
      ["First", mixedSheet()],
      ["Second", XLSX.utils.aoa_to_sheet([["Other"], ["ignored"]])],
    ]);
    const sheet = parseXlsxBuffer(buf, "m.xlsx");
    expect({
      columns: sheet.columns,
      rows: sheet.rows,
      blankRowCount: sheet.blankRowCount,
      sourceSheet: sheet.sourceSheet,
    }).toEqual(MIXED_GOLDEN);
  });

  it("the same workbook saved as legacy .xls (BIFF8) parses identically", () => {
    const buf = book([["First", mixedSheet()]], "biff8");
    const sheet = parseBuffer({ buffer: buf, fileName: "m.xls", mimeType: "application/vnd.ms-excel" });
    expect(sheet.format).toBe("xlsx");
    expect(sheet.columns).toEqual(MIXED_GOLDEN.columns);
    expect(sheet.rows).toEqual(MIXED_GOLDEN.rows);
  });

  it("ragged rows are padded with empty strings", () => {
    const buf = book([["Ragged", XLSX.utils.aoa_to_sheet([["A", "B", "C"], ["1"], [null, null, "3"]])]]);
    const sheet = parseXlsxBuffer(buf, "r.xlsx");
    expect(sheet.columns).toEqual(["A", "B", "C"]);
    expect(sheet.rows).toEqual([
      { A: "1", B: "", C: "" },
      { A: "", B: "", C: "3" },
    ]);
  });

  it("CSV golden (BOM, quotes, CRLF, Arabic, duplicate headers)", () => {
    const csv = '﻿SKU,الاسم,"Price",Price\r\nA-1,"قميص, قطن","1,234.50",99\r\n\r\n"A-""2""",x,-3,\r\n';
    const sheet = parseCsvBuffer(Buffer.from(csv, "utf8"), "p.csv");
    expect(sheet).toEqual({
      fileName: "p.csv",
      format: "csv",
      columns: ["SKU", "الاسم", "Price", "Price (2)"],
      rows: [
        { SKU: "A-1", الاسم: "قميص, قطن", Price: "1,234.50", "Price (2)": "99" },
        { SKU: 'A-"2"', الاسم: "x", Price: "-3", "Price (2)": "" },
      ],
      blankRowCount: 2,
    });
  });
});

/* ───────────────────────── malicious ──────────────────────────────── */

describe("prototype-pollution header keys are refused", () => {
  for (const header of ["__proto__", "constructor", " Prototype "]) {
    it(`xlsx header ${JSON.stringify(header)}`, () => {
      const buf = book([["S", XLSX.utils.aoa_to_sheet([["SKU", header], ["T1", '{"polluted":1}']])]]);
      expect(() => parseXlsxBuffer(buf, "p.xlsx")).toThrowError(
        expect.objectContaining({ code: "INVALID_HEADER" }),
      );
    });

    it(`csv header ${JSON.stringify(header)}`, () => {
      const csv = `SKU,${header}\nT1,{"polluted":1}\n`;
      expect(() => parseCsvBuffer(Buffer.from(csv), "p.csv")).toThrowError(
        expect.objectContaining({ code: "INVALID_HEADER" }),
      );
    });
  }

  it("a first sheet named __proto__ is refused without polluting", () => {
    // SheetJS stores it as the workbook.Sheets object's own prototype, not an
    // own key — the parser treats that as a missing sheet.
    const buf = book([["__proto__", XLSX.utils.aoa_to_sheet([["A"], ["1"]])]]);
    expect(() => parseXlsxBuffer(buf, "p.xlsx")).toThrowError(
      expect.objectContaining({ code: "NO_SHEETS" }),
    );
  });
});

describe("size limits", () => {
  it("refuses more than maxColumns columns (xlsx + csv)", () => {
    const header = Array.from({ length: 201 }, (_, i) => `c${i}`);
    const buf = book([["S", XLSX.utils.aoa_to_sheet([header, header.map(() => "v")])]]);
    expect(() => parseXlsxBuffer(buf, "p.xlsx")).toThrowError(
      expect.objectContaining({ code: "TOO_MANY_COLUMNS" }),
    );
    expect(() => parseCsvBuffer(Buffer.from(header.join(",") + "\n"), "p.csv")).toThrowError(
      expect.objectContaining({ code: "TOO_MANY_COLUMNS" }),
    );
  });

  it("refuses more than maxRows data rows (xlsx + csv)", () => {
    const aoa = [["A"], ["1"], ["2"], ["3"], ["4"]];
    const buf = book([["S", XLSX.utils.aoa_to_sheet(aoa)]]);
    expect(() => parseXlsxBuffer(buf, "p.xlsx", { maxRows: 3 })).toThrowError(
      expect.objectContaining({ code: "TOO_MANY_ROWS" }),
    );
    expect(() =>
      parseCsvBuffer(Buffer.from(aoa.map((r) => r.join(",")).join("\n")), "p.csv", { maxRows: 3 }),
    ).toThrowError(expect.objectContaining({ code: "TOO_MANY_ROWS" }));
  });

  it("refuses a sheet whose real cells span far more rows than allowed", () => {
    const ws = XLSX.utils.aoa_to_sheet([["A"], ["1"]]);
    ws["A50"] = { t: "s", v: "far" };
    ws["!ref"] = "A1:A50";
    const buf = book([["S", ws]]);
    expect(() => parseXlsxBuffer(buf, "p.xlsx", { maxRows: 3 })).toThrowError(
      expect.objectContaining({ code: "TOO_MANY_ROWS" }),
    );
  });

  it("an inflated <dimension> (A1:XFD1048576) is clamped to the real cells", () => {
    // SheetJS's writer would iterate the whole range, so write a normal file
    // and patch the <dimension> tag of the sheet part afterwards.
    const buf = withSheetXml(
      book([["S", XLSX.utils.aoa_to_sheet([["SKU", "Name"], ["T1", "Shirt"]])]]),
      (xml) => xml.replace(/<dimension ref="[^"]*"/, '<dimension ref="A1:XFD1048576"'),
    );
    expect(XLSX.read(buf, { type: "buffer" }).Sheets.S!["!ref"]).toBe("A1:XFD1048576");
    const started = Date.now();
    const sheet = parseXlsxBuffer(buf, "p.xlsx");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(sheet.columns).toEqual(["SKU", "Name"]);
    expect(sheet.rows).toEqual([{ SKU: "T1", Name: "Shirt" }]);
  });
});

/** Rewrite xl/worksheets/sheet1.xml inside an xlsx written by SheetJS. */
function withSheetXml(xlsx: Buffer, edit: (xml: string) => string): Buffer {
  const cfb = XLSX.CFB.read(xlsx, { type: "buffer" });
  const idx = cfb.FullPaths.findIndex((p: string) => p.endsWith("xl/worksheets/sheet1.xml"));
  const entry = cfb.FileIndex[idx]!;
  const content = Buffer.from(edit(Buffer.from(entry.content as Uint8Array).toString("utf8")));
  entry.content = content;
  entry.size = content.length;
  return Buffer.from(XLSX.CFB.write(cfb, { fileType: "zip", type: "buffer" }) as Uint8Array);
}

describe("formulas", () => {
  it("a deeply nested formula yields only its cached value, never the formula text", () => {
    const depth = 500;
    const f = "IF(".repeat(depth) + "1" + ",1,0)".repeat(depth);
    const ws = XLSX.utils.aoa_to_sheet([["SKU", "Qty"], ["T1", 0]]);
    ws["B2"] = { t: "n", v: 42, f };
    const buf = book([["S", ws]]);
    const sheet = parseXlsxBuffer(buf, "p.xlsx");
    expect(sheet.rows).toEqual([{ SKU: "T1", Qty: "42" }]);
    expect(JSON.stringify(sheet)).not.toContain("IF(");
  });
});

/* ───────────────────────── containers ─────────────────────────────── */

interface ZipEntry {
  name: string;
  data: Buffer;
  method: 0 | 8;
  uncompressedSize: number;
}

/** Minimal ZIP writer. `cdCopies` repeats each central-directory record
 *  (all pointing at the same local entry) to model an overlapping-entry bomb. */
function makeZip(entries: ZipEntry[], cdCopies = 1): Buffer {
  const locals: Buffer[] = [];
  const cds: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(e.method, 8);
    lh.writeUInt32LE(0, 14);
    lh.writeUInt32LE(e.data.length, 18);
    lh.writeUInt32LE(e.uncompressedSize >>> 0, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    const local = Buffer.concat([lh, name, e.data]);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt32LE(e.data.length, 20);
    cd.writeUInt32LE(e.uncompressedSize >>> 0, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    for (let i = 0; i < cdCopies; i++) cds.push(Buffer.concat([cd, name]));
    locals.push(local);
    offset += local.length;
  }
  const cdBuf = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(cds.length, 8);
  eocd.writeUInt16LE(cds.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

describe("container guards", () => {
  it("refuses a single-entry zip bomb (70 MiB of zeros, ~70 KiB on disk)", () => {
    const raw = Buffer.alloc(70 * 1024 * 1024);
    const zip = makeZip([
      { name: "xl/worksheets/sheet1.xml", data: deflateRawSync(raw), method: 8, uncompressedSize: 10 },
    ]);
    expect(zip.length).toBeLessThan(5 * 1024 * 1024);
    expect(() => parseXlsxBuffer(zip, "bomb.xlsx")).toThrowError(
      expect.objectContaining({ code: "ARCHIVE_TOO_LARGE" }),
    );
  });

  it("refuses overlapping central-directory entries that re-inflate one stream", () => {
    const raw = Buffer.alloc(1024 * 1024);
    const zip = makeZip(
      [{ name: "a.xml", data: deflateRawSync(raw), method: 8, uncompressedSize: raw.length }],
      100,
    );
    expect(() => parseXlsxBuffer(zip, "bomb.xlsx")).toThrowError(
      expect.objectContaining({ code: "ARCHIVE_TOO_LARGE" }),
    );
  });

  it("refuses a zip with an unsupported compression method", () => {
    const zip = makeZip([{ name: "a.xml", data: Buffer.from("x"), method: 0, uncompressedSize: 1 }]);
    zip.writeUInt16LE(12, 8); // local header: method 12 (bzip2)
    expect(() => parseXlsxBuffer(zip, "p.xlsx")).toThrowError(
      expect.objectContaining({ code: "PARSE_FAILED" }),
    );
  });

  it("refuses a truncated / corrupt zip", () => {
    const buf = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 0xff)]);
    expect(() => parseXlsxBuffer(buf, "p.xlsx")).toThrowError(
      expect.objectContaining({ code: "PARSE_FAILED" }),
    );
  });

  it("refuses HTML / text renamed to .xlsx or .xls (SheetJS text sniffers never run)", () => {
    const html = Buffer.from("<html><table><tr><td>A</td></tr><tr><td>1</td></tr></table></html>");
    expect(() =>
      parseBuffer({ buffer: html, fileName: "p.xls", mimeType: "application/vnd.ms-excel" }),
    ).toThrowError(expect.objectContaining({ code: "UNSUPPORTED_FORMAT" }));
    expect(() =>
      parseBuffer({ buffer: Buffer.from("A,B\n1,2\n"), fileName: "p.xlsx", mimeType: XLSX_MIME }),
    ).toThrowError(expect.objectContaining({ code: "UNSUPPORTED_FORMAT" }));
  });
});
