import { unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";

export const MAX_XLSX_COMPRESSED_BYTES = 12 * 1024 * 1024; // 12 MB (covers 8.06 MB EC V1.0 workbook)
export const MAX_XLSX_INFLATED_BYTES = 25 * 1024 * 1024; // 25 MB aggregate across selected entries
export const MAX_XLSX_ROWS = 500;
export const MAX_XLSX_COLS = 200;
export const MAX_SHARED_STRINGS = 250_000;
export const MAX_CELL_CHARS = 4_096;

export type WorkbookAdapterKind =
  | "ec-definitive-v1"
  | "ec-transitional"
  | "generic-customs";

export type ExtractedCell = {
  ref: string;
  col: number;
  value: string;
  formula?: string;
  formulaError?: boolean;
  formulaUncached?: boolean;
};

export type ExtractedSheet = {
  name: string;
  rows: ExtractedCell[][];
};

export type ParsedWorkbook = {
  adapter: WorkbookAdapterKind;
  sheetNames: string[];
  extractedSheets: ExtractedSheet[];
  warnings: string[];
};

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  trimValues: false,
  maxNestedTags: 32,
});

const EXCEL_ERROR_RE = /^#(?:REF!|N\/A|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!|CALC!|SPILL!)$/i;

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
  if (!m) return null;
  const col = colLettersToIndex(m[1]);
  const row = Number(m[2]) - 1;
  if (col < 0 || col >= MAX_XLSX_COLS || row < 0) return null;
  return { row, col };
}

function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function textOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (node && typeof node === "object") {
    const rec = node as Record<string, unknown>;
    if ("#text" in rec) return textOf(rec["#text"]);
    if ("t" in rec) return textOf(rec.t);
    if ("r" in rec) {
      return asArray(rec.r)
        .map((run) => textOf(run))
        .join("");
    }
  }
  return "";
}

function sanitizeXmlText(bytes: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes);
  if (/<!(?:DOCTYPE|ENTITY)/i.test(text)) {
    throw new Error("Workbook XML contains disallowed DTD/ENTITY declarations.");
  }
  return text;
}

function parseSharedStrings(xmlBytes?: Uint8Array): string[] {
  if (!xmlBytes) return [];
  const doc = xmlParser.parse(sanitizeXmlText(xmlBytes));
  const sst = doc?.sst;
  if (!sst) return [];
  const items = asArray(sst.si);
  if (items.length > MAX_SHARED_STRINGS) {
    throw new Error(
      `Workbook shared string table exceeds limit (${MAX_SHARED_STRINGS}).`,
    );
  }
  return items.map((si) => textOf(si).slice(0, MAX_CELL_CHARS));
}

function parseWorksheet(
  name: string,
  xmlBytes: Uint8Array,
  sharedStrings: string[],
): { sheet: ExtractedSheet; warnings: string[] } {
  const doc = xmlParser.parse(sanitizeXmlText(xmlBytes));
  const sheetData = doc?.worksheet?.sheetData;
  const rawRows = asArray(sheetData?.row);
  const rows: ExtractedCell[][] = [];
  const warnings: string[] = [];
  let truncated = false;

  for (const r of rawRows) {
    if (rows.length >= MAX_XLSX_ROWS) {
      truncated = true;
      break;
    }
    const rawCells = asArray(r?.c);
    const parsedRow: ExtractedCell[] = [];
    for (const c of rawCells) {
      const ref = String(c?.["@_r"] || "");
      const pos = parseCellRef(ref);
      if (!pos) continue;
      const cellType = String(c?.["@_t"] || "");
      const hasFormula = c?.f !== undefined;
      const formula = hasFormula ? textOf(c.f) : undefined;
      let value = "";
      let formulaError = false;
      let formulaUncached = false;

      if (cellType === "s") {
        const idx = Number(textOf(c.v));
        value =
          Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
            ? sharedStrings[idx]
            : "";
      } else if (cellType === "inlineStr") {
        value = textOf(c.is);
      } else if (cellType === "b") {
        value = textOf(c.v) === "1" ? "TRUE" : "FALSE";
      } else if (cellType === "e") {
        value = textOf(c.v) || "#VALUE!";
        formulaError = true;
      } else {
        value = textOf(c.v);
      }

      value = value.slice(0, MAX_CELL_CHARS).trim();
      if (EXCEL_ERROR_RE.test(value)) {
        formulaError = true;
      }
      if (hasFormula && value === "") {
        formulaUncached = true;
      }
      if (value !== "" || hasFormula) {
        parsedRow.push({
          ref,
          col: pos.col,
          value,
          ...(formula ? { formula } : {}),
          ...(formulaError ? { formulaError: true } : {}),
          ...(formulaUncached ? { formulaUncached: true } : {}),
        });
      }
    }
    if (parsedRow.length > 0) {
      rows.push(parsedRow);
    }
  }

  if (truncated) {
    warnings.push(
      `Sheet "${name}" exceeded ${MAX_XLSX_ROWS} populated rows and was bounded at ${MAX_XLSX_ROWS} rows.`,
    );
  }
  return { sheet: { name, rows }, warnings };
}

/**
 * Selective OOXML (.xlsx) workbook reader.
 * Never inflates unused reference sheets from large 34-sheet official workbooks.
 */
export function parseXlsxSelective(bytes: Uint8Array): ParsedWorkbook {
  if (bytes.byteLength === 0) {
    throw new Error("Uploaded workbook is empty.");
  }
  if (bytes.byteLength > MAX_XLSX_COMPRESSED_BYTES) {
    throw new Error(
      `Workbook exceeds the ${Math.round(MAX_XLSX_COMPRESSED_BYTES / (1024 * 1024))} MB compressed size limit.`,
    );
  }
  // Check ZIP local file header signature (PK\x03\x04) vs legacy OLE2 .xls (\xD0\xCF\x11\xE0)
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    throw new Error(
      "Legacy binary .xls or encrypted Office workbooks are not supported. Save the workbook as an unencrypted .xlsx or CSV file and re-upload.",
    );
  }
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("File is not a valid .xlsx (OOXML ZIP) workbook.");
  }

  // Pass 1: inspect ZIP directory & extract ONLY workbook metadata + safety checks
  let hasEncryption = false;
  let hasMacros = false;
  let hasExternalLinks = false;
  const metaNeeded = new Set([
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
  ]);
  let inflatedTotal = 0;

  const metaEntries = unzipSync(bytes, {
    filter(file) {
      const name = file.name.replace(/\\/g, "/");
      if (/^(?:EncryptionInfo|EncryptedPackage)$/i.test(name)) {
        hasEncryption = true;
        return false;
      }
      if (/^xl\/vbaProject\.bin$/i.test(name)) {
        hasMacros = true;
        return false;
      }
      if (/^xl\/externalLinks\//i.test(name)) {
        hasExternalLinks = true;
        return false;
      }
      if (metaNeeded.has(name)) {
        if (file.originalSize > MAX_XLSX_INFLATED_BYTES) {
          throw new Error("Workbook metadata entry exceeds safe expansion limit.");
        }
        inflatedTotal += file.originalSize;
        return true;
      }
      return false;
    },
  });

  if (hasEncryption) {
    throw new Error(
      "Password-protected or encrypted workbooks cannot be processed. Remove encryption and re-upload.",
    );
  }
  if (hasMacros) {
    throw new Error(
      "Macro-enabled workbooks (.xlsm / VBA) are rejected for security. Save as standard .xlsx without macros.",
    );
  }

  const warnings: string[] = [];
  if (hasExternalLinks) {
    warnings.push(
      "External workbook links were detected and ignored for safety.",
    );
  }

  const wbBytes = metaEntries["xl/workbook.xml"];
  const relsBytes = metaEntries["xl/_rels/workbook.xml.rels"];
  if (!wbBytes || !relsBytes) {
    throw new Error(
      "Invalid .xlsx structure: missing xl/workbook.xml or relationships.",
    );
  }

  const wbDoc = xmlParser.parse(sanitizeXmlText(wbBytes));
  const relsDoc = xmlParser.parse(sanitizeXmlText(relsBytes));
  const relMap = new Map<string, string>();
  for (const rel of asArray(relsDoc?.Relationships?.Relationship)) {
    const id = String(rel?.["@_Id"] || "");
    let target = String(rel?.["@_Target"] || "").replace(/^\/+/, "");
    if (!target.startsWith("xl/")) target = "xl/" + target.replace(/^\.\//, "");
    if (id && target) relMap.set(id, target);
  }

  const sheetsMeta: { name: string; target: string }[] = [];
  for (const sh of asArray(wbDoc?.workbook?.sheets?.sheet)) {
    const name = String(sh?.["@_name"] || "").trim();
    const rid = String(sh?.["@_r:id"] || sh?.["@_id"] || "");
    const target = relMap.get(rid);
    if (name && target) sheetsMeta.push({ name, target });
  }

  if (sheetsMeta.length === 0) {
    throw new Error("Workbook contains no readable worksheets.");
  }

  const sheetNames = sheetsMeta.map((s) => s.name);
  const nameSet = new Set(sheetNames.map((n) => n.toLowerCase()));

  let adapter: WorkbookAdapterKind = "generic-customs";
  let selectedTargets: { name: string; target: string }[] = [];

  if (
    nameSet.has("summary_4_goods") ||
    (nameSet.has("a_instdata") && nameSet.has("i_processes&products"))
  ) {
    adapter = "ec-definitive-v1";
    const wanted = new Set([
      "a_instdata",
      "summary_4_goods",
      "i_processes&products",
      "j_precursors",
    ]);
    selectedTargets = sheetsMeta.filter((s) =>
      wanted.has(s.name.toLowerCase()),
    );
  } else if (
    nameSet.has("summary_communication") ||
    (nameSet.has("a_instdata") && nameSet.has("d_processes"))
  ) {
    adapter = "ec-transitional";
    const wanted = new Set([
      "a_instdata",
      "summary_communication",
      "d_processes",
      "e_purchprec",
    ]);
    selectedTargets = sheetsMeta.filter((s) =>
      wanted.has(s.name.toLowerCase()),
    );
  } else {
    adapter = "generic-customs";
    selectedTargets = sheetsMeta.slice(0, 5);
  }

  // Pass 2: inflate ONLY sharedStrings.xml and the selected target worksheets
  const targetPaths = new Set<string>([
    "xl/sharedStrings.xml",
    ...selectedTargets.map((s) => s.target),
  ]);

  const dataEntries = unzipSync(bytes, {
    filter(file) {
      const name = file.name.replace(/\\/g, "/");
      if (!targetPaths.has(name)) return false;
      if (inflatedTotal + file.originalSize > MAX_XLSX_INFLATED_BYTES) {
        throw new Error(
          `Selected workbook entries exceed the ${Math.round(MAX_XLSX_INFLATED_BYTES / (1024 * 1024))} MB memory safety budget.`,
        );
      }
      inflatedTotal += file.originalSize;
      return true;
    },
  });

  const sharedStrings = parseSharedStrings(dataEntries["xl/sharedStrings.xml"]);
  const extractedSheets: ExtractedSheet[] = [];

  for (const sel of selectedTargets) {
    const sheetBytes = dataEntries[sel.target];
    if (!sheetBytes) continue;
    const { sheet, warnings: sheetWarnings } = parseWorksheet(
      sel.name,
      sheetBytes,
      sharedStrings,
    );
    extractedSheets.push(sheet);
    warnings.push(...sheetWarnings);
  }

  return {
    adapter,
    sheetNames,
    extractedSheets,
    warnings,
  };
}
