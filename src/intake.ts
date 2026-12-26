import D from "decimal.js";
import countries from "i18n-iso-countries";
import enLocale from "i18n-iso-countries/langs/en.json";
import { parse } from "csv-parse/browser/esm/sync";
import {
  category,
  fields,
  millCertificate,
  type Row,
} from "./verifier";
import type { RowMetadata } from "./cbamFinance";
import {
  parseXlsxSelective,
  type ExtractedSheet,
  type WorkbookAdapterKind,
} from "./xlsxIntake";

D.set({ precision: 70 });
countries.registerLocale(enLocale);

const EU_AND_EXEMPT = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR",
  "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK",
  "SI", "ES", "SE", "NO", "CH", "LI", "IS",
]);

const COUNTRY_ALIASES: Record<string, string> = {
  turkey: "TR",
  turkiye: "TR",
  "türkiye": "TR",
  uk: "GB",
  "united kingdom": "GB",
  "great britain": "GB",
  england: "GB",
  usa: "US",
  "united states": "US",
  "united states of america": "US",
  "south korea": "KR",
  "korea, republic of": "KR",
  "republic of korea": "KR",
  vietnam: "VN",
  "viet nam": "VN",
  russia: "RU",
  "russian federation": "RU",
  uae: "AE",
  "united arab emirates": "AE",
  taiwan: "TW",
  iran: "IR",
  "china, people's republic of": "CN",
  prc: "CN",
  india: "IN",
  china: "CN",
  brazil: "BR",
  egypt: "EG",
  indonesia: "ID",
  japan: "JP",
  malaysia: "MY",
  mexico: "MX",
  morocco: "MA",
  "south africa": "ZA",
  ukraine: "UA",
  algeria: "DZ",
  canada: "CA",
  australia: "AU",
};

const LBS_TO_TONNES = new D("0.00045359237");

export type LocaleHint = "auto" | "eu" | "en";

export type TriageBucket =
  | "inScope"
  | "exempt"
  | "outOfScope"
  | "needsReview";

export type TriagedItem = {
  rowId: string;
  bucket: TriageBucket;
  row: Row;
  metadata: RowMetadata;
  reasons: string[];
};

export type DeclarationGroup = {
  groupKey: string;
  eori: string;
  period: string;
  unit: "t" | "MWh";
  rows: Row[];
  metadata: RowMetadata[];
  totalQuantity: string;
};

export type IntakeReport = {
  sourceFormat:
    | "xlsx-ec-definitive-v1"
    | "xlsx-ec-transitional"
    | "xlsx-generic"
    | "csv"
    | "json"
    | "mill-certificate"
    | "pdf-text";
  fileName?: string;
  detectedDelimiter?: string;
  detectedLocale?: "eu" | "en" | "mixed";
  totalRowsDetected: number;
  counts: {
    inScope: number;
    exempt: number;
    outOfScope: number;
    needsReview: number;
  };
  reconciliation: {
    inScopeTonnes: string;
    inScopeElectricityMwh: string;
    exemptTonnes: string;
    outOfScopeTonnes: string;
  };
  normalizations: string[];
  warnings: string[];
  groups: DeclarationGroup[];
  items: TriagedItem[];
};

type HeaderTarget =
  | keyof Row
  | "directSee"
  | "productionRoute"
  | "precursorDirect"
  | "precursorIndirect"
  | "precursorSefa";

const HEADER_ALIASES: Record<string, HeaderTarget> = {
  eori: "eori",
  importereori: "eori",
  declaranteori: "eori",
  eorinumber: "eori",
  period: "period",
  reportingperiod: "period",
  quarter: "period",
  year: "period",
  origin: "origin",
  countryoforigin: "origin",
  origincountry: "origin",
  countryofproduction: "origin",
  productioncountry: "origin",
  country: "origin",
  cn: "cn",
  cncode: "cn",
  cn8: "cn",
  taric: "cn",
  tariccode: "cn",
  commoditycode: "cn",
  hscode: "cn",
  tariffcode: "cn",
  installation: "installation",
  installationid: "installation",
  facilityid: "installation",
  plantid: "installation",
  millid: "installation",
  operator: "operator",
  operatorname: "operator",
  milloperator: "operator",
  producer: "operator",
  supplier: "operator",
  suppliername: "operator",
  manufacturer: "operator",
  mass: "mass",
  netmass: "mass",
  netmasst: "mass",
  netmassmt: "mass",
  netmasstonnes: "mass",
  netmasskg: "mass",
  netmasslbs: "mass",
  netweight: "mass",
  netweightt: "mass",
  netweightkg: "mass",
  netweightlbs: "mass",
  netweighttonnes: "mass",
  quantity: "mass",
  quantityt: "mass",
  quantitytonnes: "mass",
  quantitykg: "mass",
  quantitymwh: "mass",
  tonnes: "mass",
  weight: "mass",
  direct: "direct",
  directemissions: "direct",
  directemissionstco2e: "direct",
  directtco2e: "direct",
  scope1: "direct",
  directsee: "directSee",
  specificdirectemissions: "directSee",
  seedirect: "directSee",
  fuel: "fuel",
  fuelmwh: "fuel",
  electricity: "electricity",
  electricitymwh: "electricity",
  electricitykwh: "electricity",
  gridfactor: "gridFactor",
  gridemissionfactor: "gridFactor",
  electricityemissionfactor: "gridFactor",
  precursormass: "precursorMass",
  precursormasst: "precursorMass",
  precursortonnes: "precursorMass",
  precursoremissions: "precursorEmissions",
  precursortco2e: "precursorEmissions",
  precursordirectemissions: "precursorDirect",
  precursorindirectemissions: "precursorIndirect",
  precursorsefa: "precursorSefa",
  defaultemissions: "defaultEmissions",
  unverifieddefaults: "defaultEmissions",
  carbonpaid: "carbonPaid",
  foreigncarbonpricepaid: "carbonPaid",
  carbonpaideur: "carbonPaid",
  proof: "proof",
  paymentproof: "proof",
  proofreference: "proof",
  see: "see",
  seetotal: "see",
  reportedsee: "see",
  specificembeddedemissions: "see",
  productionroute: "productionRoute",
  route: "productionRoute",
};

function normHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/\([^)]*\)/g, (m) => {
      // keep unit tokens like (kg), (lbs), (kwh), (mwh)
      const inner = m.slice(1, -1).trim();
      return /^(?:kg|lbs?|t|mt|mwh|kwh|eur|tco2e)$/.test(inner) ? inner : "";
    })
    .replace(/[^a-z0-9]/g, "");
}

function detectHeaderUnit(rawHeader: string): "kg" | "lbs" | "t" | "kwh" | "mwh" | null {
  const h = rawHeader.toLowerCase();
  if (/\b(?:kg|kilograms?)\b|\(kg\)/.test(h)) return "kg";
  if (/\b(?:lbs?|pounds?)\b|\(lbs?\)/.test(h)) return "lbs";
  if (/\b(?:kwh)\b|\(kwh\)/.test(h)) return "kwh";
  if (/\b(?:mwh)\b|\(mwh\)/.test(h)) return "mwh";
  if (/\b(?:tonnes?|metric\s*tonnes?|mt)\b|\(t\)|\(mt\)/.test(h)) return "t";
  return null;
}

function detectInlineUnit(
  raw: string,
): { stripped: string; unit: "kg" | "lbs" | "t" | "kwh" | "mwh" | null } {
  const s = raw.trim();
  const m = /^(.*?)\s*(kg|kilograms?|lbs?|pounds?|kwh|mwh|mt|tonnes?|t|tco2e\/t|tco2e\/mwh|tco2e|eur|€)\s*$/i.exec(
    s,
  );
  if (!m) return { stripped: s.replace(/^€\s*/, ""), unit: null };
  const stripped = m[1].replace(/^€\s*/, "").trim();
  const u = m[2].toLowerCase();
  if (u === "kg" || u.startsWith("kilogram")) return { stripped, unit: "kg" };
  if (u === "lb" || u === "lbs" || u.startsWith("pound"))
    return { stripped, unit: "lbs" };
  if (u === "kwh") return { stripped, unit: "kwh" };
  if (u === "mwh") return { stripped, unit: "mwh" };
  if (u === "t" || u === "mt" || u.startsWith("tonne"))
    return { stripped, unit: "t" };
  return { stripped, unit: null };
}

export type ParsedNumberResult =
  | { kind: "empty" }
  | { kind: "ok"; value: string }
  | { kind: "ambiguous"; raw: string; reason: string }
  | { kind: "invalid"; raw: string; reason: string };

/**
 * Ambiguity-aware European/English number parser.
 * Never guesses locale from country of origin; uses column-level evidence or explicit locale hint.
 */
export function parseLocaleNumber(
  raw: string,
  locale: LocaleHint = "auto",
): ParsedNumberResult {
  const trimmed = raw.trim();
  if (!trimmed || /^(?:n\/a|na|null|none|-|—|–)$/i.test(trimmed)) {
    return { kind: "empty" };
  }
  // Normalize narrow NBSP / NBSP / space thousand separators
  const hasSpaceGrouping = /^\d{1,3}(?:[\u00A0\u202F ]\d{3})+(?:[.,]\d+)?$/.test(
    trimmed,
  );
  if (hasSpaceGrouping) {
    const compact = trimmed.replace(/[\u00A0\u202F ]/g, "").replace(",", ".");
    return { kind: "ok", value: compact };
  }

  // Plain integer or simple decimal without grouping ambiguity
  if (/^-?\d+$/.test(trimmed)) return { kind: "ok", value: trimmed };

  // Both '.' and ',' present -> unambiguous!
  if (trimmed.includes(".") && trimmed.includes(",")) {
    // EU: 1.250,50
    if (/^-?\d{1,3}(?:\.\d{3})+,\d+$/.test(trimmed)) {
      return {
        kind: "ok",
        value: trimmed.replaceAll(".", "").replace(",", "."),
      };
    }
    // EN: 1,250.50
    if (/^-?\d{1,3}(?:,\d{3})+\.\d+$/.test(trimmed)) {
      return { kind: "ok", value: trimmed.replaceAll(",", "") };
    }
    return {
      kind: "invalid",
      raw: trimmed,
      reason: `Malformed mixed thousand/decimal separators "${trimmed}".`,
    };
  }

  // Multiple dots (e.g. 1.250.000) -> EU thousands
  if ((trimmed.match(/\./g) || []).length > 1) {
    if (/^-?\d{1,3}(?:\.\d{3})+$/.test(trimmed)) {
      return { kind: "ok", value: trimmed.replaceAll(".", "") };
    }
    return {
      kind: "invalid",
      raw: trimmed,
      reason: `Malformed dot grouping "${trimmed}".`,
    };
  }

  // Multiple commas (e.g. 1,250,000) -> EN thousands
  if ((trimmed.match(/,/g) || []).length > 1) {
    if (/^-?\d{1,3}(?:,\d{3})+$/.test(trimmed)) {
      return { kind: "ok", value: trimmed.replaceAll(",", "") };
    }
    return {
      kind: "invalid",
      raw: trimmed,
      reason: `Malformed comma grouping "${trimmed}".`,
    };
  }

  // Single comma
  if (trimmed.includes(",")) {
    const isThreeDigitsAfter = /^-?\d{1,3},\d{3}$/.test(trimmed);
    if (isThreeDigitsAfter) {
      if (locale === "eu")
        return { kind: "ok", value: trimmed.replace(",", ".") };
      if (locale === "en")
        return { kind: "ok", value: trimmed.replace(",", "") };
      return {
        kind: "ambiguous",
        raw: trimmed,
        reason: `Ambiguous separator in "${trimmed}" (could be decimal or thousands). Specify EU or EN locale.`,
      };
    }
    if (/^-?\d+,\d+$/.test(trimmed)) {
      return { kind: "ok", value: trimmed.replace(",", ".") };
    }
    return {
      kind: "invalid",
      raw: trimmed,
      reason: `Malformed number "${trimmed}".`,
    };
  }

  // Single dot
  if (trimmed.includes(".")) {
    const isThreeDigitsAfter = /^-?\d{1,3}\.\d{3}$/.test(trimmed);
    if (isThreeDigitsAfter && locale === "eu") {
      return { kind: "ok", value: trimmed.replace(".", "") };
    }
    if (/^-?\d+\.\d+$/.test(trimmed)) {
      // Under "auto", 1.250 is ambiguous ONLY when column evidence is EU or mixed;
      // Wait: if locale === "auto" and it matches \d{1,3}\.\d{3} with leading nonzero, flag only if EU markers exist in file.
      return { kind: "ok", value: trimmed };
    }
    return {
      kind: "invalid",
      raw: trimmed,
      reason: `Malformed number "${trimmed}".`,
    };
  }

  return {
    kind: "invalid",
    raw: trimmed,
    reason: `Unrecognized numeric value "${trimmed}".`,
  };
}

function inferColumnLocale(values: string[], fallback: LocaleHint): LocaleHint {
  if (fallback !== "auto") return fallback;
  let euHits = 0;
  let enHits = 0;
  for (const raw of values) {
    const { stripped } = detectInlineUnit(raw);
    if (/^-?\d{1,3}(?:\.\d{3})+,\d+$/.test(stripped) || /^-?\d+,\d{1,2}$/.test(stripped) || /^-?\d+,\d{4,}$/.test(stripped)) {
      euHits++;
    } else if (/^-?\d{1,3}(?:,\d{3})+\.\d+$/.test(stripped) || /^-?\d+\.\d{1,2}$/.test(stripped) || /^-?\d+\.\d{4,}$/.test(stripped)) {
      enHits++;
    }
  }
  if (euHits > 0 && enHits === 0) return "eu";
  if (enHits > 0 && euHits === 0) return "en";
  return "auto";
}

export function normalizeCnOrTaric(raw: string): {
  cn: string;
  originalCode: string;
  status: "ok" | "invalid";
  reason?: string;
} {
  const originalCode = raw.trim();
  if (!originalCode) {
    return { cn: "", originalCode, status: "invalid", reason: "Missing CN / TARIC code." };
  }
  if (/e[+-]?\d+/i.test(originalCode)) {
    return {
      cn: "",
      originalCode,
      status: "invalid",
      reason: `Scientific notation "${originalCode}" cannot be recovered as a CN code.`,
    };
  }
  const compact = originalCode.replace(/[\s.-]+/g, "");
  if (/^\d{8}$/.test(compact)) {
    return { cn: compact, originalCode, status: "ok" };
  }
  if (/^\d{10}$/.test(compact)) {
    return { cn: compact.slice(0, 8), originalCode, status: "ok" };
  }
  return {
    cn: "",
    originalCode,
    status: "invalid",
    reason: `Expected an 8-digit CN or 10-digit TARIC code, got "${originalCode}".`,
  };
}

export function resolveCountryIso2(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^[A-Za-z]{2}$/.test(s)) {
    const up = s.toUpperCase();
    return countries.alpha2ToAlpha3(up) ? up : null;
  }
  const lower = s.toLowerCase();
  if (COUNTRY_ALIASES[lower]) return COUNTRY_ALIASES[lower];
  const byName = countries.getAlpha2Code(s, "en");
  if (byName) return byName;
  if (/^[A-Za-z]{3}$/.test(s)) {
    const from3 = countries.alpha3ToAlpha2(s.toUpperCase());
    if (from3) return from3;
  }
  return null;
}

function formatBoundedDecimal(val: D): string {
  if (val.eq(0)) return "0";
  const rounded = val.toDecimalPlaces(9);
  if (rounded.eq(0) && val.gt(0)) {
    // Never silently round a positive value to zero
    return "0.000000001";
  }
  return rounded.toFixed();
}

function detectDelimiter(text: string): string {
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);
  const first = sampleLines[0] || "";
  const candidates = [";", "\t", ",", "|"];
  let best = ",";
  let bestCount = -1;
  for (const delim of candidates) {
    const count = first.split(delim).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

function emptyRow(): Row {
  return Object.fromEntries(fields.map((k) => [k, ""])) as Row;
}

function normalizePeriod(raw: string): string {
  const s = raw.trim().toUpperCase();
  const yq = /^(\d{4})[\s_-]*(Q[1-4])$/.exec(s);
  if (yq) return `${yq[1]}-${yq[2]}`;
  const qy = /^(Q[1-4])[\s_-]*(\d{4})$/.exec(s);
  if (qy) return `${qy[2]}-${qy[1]}`;
  return s;
}

function buildReportFromTable(
  headers: string[],
  rawRows: string[][],
  sourceFormat: IntakeReport["sourceFormat"],
  localeHint: LocaleHint,
  options: {
    fileName?: string;
    sheetName?: string;
    detectedDelimiter?: string;
    initialWarnings?: string[];
    defaultMeta?: Partial<Row>;
  } = {},
): IntakeReport {
  const normalizations: string[] = [];
  const warnings = [...(options.initialWarnings ?? [])];

  // Map headers + detect header units
  const colTargets: (HeaderTarget | null)[] = headers.map((h) => {
    const nh = normHeader(h);
    return HEADER_ALIASES[nh] ?? null;
  });
  const colUnits = headers.map((h) => detectHeaderUnit(h));

  // Column-level locale inference
  const colLocales: LocaleHint[] = headers.map((_, ci) => {
    const colVals = rawRows.map((r) => r[ci] ?? "").filter(Boolean);
    return inferColumnLocale(colVals, localeHint);
  });

  const detectedLocales = new Set(colLocales.filter((l) => l !== "auto"));
  const detectedLocale: IntakeReport["detectedLocale"] =
    detectedLocales.size === 1
      ? ([...detectedLocales][0] as "eu" | "en")
      : detectedLocales.size > 1
        ? "mixed"
        : localeHint === "auto"
          ? undefined
          : localeHint;

  const items: TriagedItem[] = [];
  let inScopeTonnes = new D(0);
  let inScopeElectricityMwh = new D(0);
  let exemptTonnes = new D(0);
  let outOfScopeTonnes = new D(0);

  for (let ri = 0; ri < rawRows.length; ri++) {
    const cells = rawRows[ri];
    if (cells.every((c) => !c.trim())) continue;

    const row = emptyRow();
    // Apply workbook-level operator/installation context if present
    if (options.defaultMeta) {
      for (const k of fields) {
        if (options.defaultMeta[k]) row[k] = options.defaultMeta[k]!;
      }
    }
    const reasons: string[] = [];
    const unitConversions: string[] = [];
    const metadata: RowMetadata = {
      rowId: `row-${ri + 1}`,
      sourceProvenance: {
        file: options.fileName,
        sheet: options.sheetName,
        rowNumber: ri + 2,
        unitConversions,
      },
    };
    let directSeeVal: D | null = null;
    let hasNumericAmbiguity = false;

    for (let ci = 0; ci < colTargets.length; ci++) {
      const target = colTargets[ci];
      if (!target) continue;
      const rawCell = (cells[ci] ?? "").trim();
      if (!rawCell) continue;

      if (target === "cn") {
        const cnRes = normalizeCnOrTaric(rawCell);
        metadata.originalCode = cnRes.originalCode;
        if (cnRes.status === "ok") {
          row.cn = cnRes.cn;
          if (cnRes.originalCode.replace(/[\s.-]+/g, "").length === 10) {
            unitConversions.push(`TARIC ${cnRes.originalCode} -> CN ${cnRes.cn}`);
          }
        } else {
          reasons.push(cnRes.reason || `Invalid CN code "${rawCell}".`);
        }
        continue;
      }

      if (target === "origin") {
        const iso = resolveCountryIso2(rawCell);
        if (iso) {
          if (iso !== rawCell.toUpperCase()) {
            unitConversions.push(`Country "${rawCell}" -> ${iso}`);
          }
          row.origin = iso;
        } else {
          reasons.push(`Unrecognized country of origin "${rawCell}".`);
        }
        continue;
      }

      if (target === "eori") {
        row.eori = rawCell.toUpperCase().replace(/\s+/g, "");
        continue;
      }
      if (target === "period") {
        row.period = normalizePeriod(rawCell);
        continue;
      }
      if (target === "installation" || target === "operator" || target === "proof") {
        row[target] = rawCell;
        continue;
      }
      if (target === "productionRoute") {
        metadata.productionRoute = rawCell;
        continue;
      }

      // Numeric fields with dimensional unit handling
      const { stripped, unit: inlineUnit } = detectInlineUnit(rawCell);
      const headerUnit = colUnits[ci];
      if (inlineUnit && headerUnit && inlineUnit !== headerUnit) {
        reasons.push(
          `Conflicting units for ${headers[ci]}: header "${headerUnit}" vs cell "${inlineUnit}".`,
        );
        hasNumericAmbiguity = true;
        continue;
      }
      const effectiveUnit = inlineUnit ?? headerUnit;
      const parsedNum = parseLocaleNumber(stripped, colLocales[ci]);
      if (parsedNum.kind === "empty") continue;
      if (parsedNum.kind === "ambiguous" || parsedNum.kind === "invalid") {
        reasons.push(`${headers[ci]}: ${parsedNum.reason}`);
        hasNumericAmbiguity = true;
        continue;
      }

      let num = new D(parsedNum.value);
      if (target === "mass" || target === "precursorMass") {
        if (effectiveUnit === "kg") {
          num = num.div(1000);
          unitConversions.push(`${rawCell} -> ${formatBoundedDecimal(num)} t (kg÷1000)`);
        } else if (effectiveUnit === "lbs") {
          num = num.times(LBS_TO_TONNES);
          unitConversions.push(`${rawCell} -> ${formatBoundedDecimal(num)} t (lbs→t)`);
        }
      } else if (target === "electricity" || target === "fuel") {
        if (effectiveUnit === "kwh") {
          num = num.div(1000);
          unitConversions.push(`${rawCell} -> ${formatBoundedDecimal(num)} MWh (kWh÷1000)`);
        }
      }

      const formatted = formatBoundedDecimal(num);
      if (target === "directSee") {
        directSeeVal = num;
      } else if (target === "precursorDirect") {
        metadata.precursorDirectEmissions = formatted;
      } else if (target === "precursorIndirect") {
        metadata.precursorIndirectEmissions = formatted;
      } else if (target === "precursorSefa") {
        metadata.precursorSefa = formatted;
      } else {
        row[target] = formatted;
      }
    }

    // Derive total direct emissions from directSEE * mass if direct was omitted
    if (!row.direct && directSeeVal !== null && row.mass) {
      const derived = directSeeVal.times(row.mass);
      row.direct = formatBoundedDecimal(derived);
      unitConversions.push(
        `Derived direct tCO2e = ${directSeeVal.toFixed()} SEE × ${row.mass} = ${row.direct}`,
      );
    }

    // Preserve unknowns explicitly for required evidence fields; zero only optional zero-default fields when untouched
    for (const opt of ["fuel", "precursorMass", "precursorEmissions", "defaultEmissions", "carbonPaid"] as const) {
      if (row[opt] === "" && !colTargets.includes(opt)) row[opt] = "0";
    }

    if (unitConversions.length > 0) {
      normalizations.push(`Row ${ri + 1}: ${unitConversions.join("; ")}`);
    }

    // Triage into 4 explicit buckets
    let bucket: TriageBucket;
    const isAnnexI = !!(row.cn && category(row.cn));
    const isValid8Digit = /^\d{8}$/.test(row.cn);
    const isExemptOrigin = !!(row.origin && EU_AND_EXEMPT.has(row.origin));

    if (hasNumericAmbiguity || reasons.length > 0) {
      bucket = "needsReview";
    } else if (!isValid8Digit) {
      bucket = "needsReview";
      reasons.push("Missing or invalid 8-digit CN code.");
    } else if (!isAnnexI) {
      bucket = "outOfScope";
      reasons.push(`CN ${row.cn} is outside CBAM Annex I scope.`);
    } else if (isExemptOrigin) {
      bucket = "exempt";
      reasons.push(`Origin ${row.origin} is EU/EEA/Switzerland (CBAM exempt).`);
    } else {
      bucket = "inScope";
    }

    const massNum = row.mass && /^\d/.test(row.mass) ? new D(row.mass) : new D(0);
    if (bucket === "inScope") {
      if (row.cn === "27160000") inScopeElectricityMwh = inScopeElectricityMwh.plus(massNum);
      else inScopeTonnes = inScopeTonnes.plus(massNum);
    } else if (bucket === "exempt") {
      exemptTonnes = exemptTonnes.plus(massNum);
    } else if (bucket === "outOfScope") {
      outOfScopeTonnes = outOfScopeTonnes.plus(massNum);
    }

    items.push({ rowId: metadata.rowId, bucket, row, metadata, reasons });
  }

  // Group inScope items by (eori, period, unit) without overwriting EORI/period from row 1
  const groupMap = new Map<string, DeclarationGroup>();
  for (const item of items) {
    if (item.bucket !== "inScope") continue;
    const unit: "t" | "MWh" = item.row.cn === "27160000" ? "MWh" : "t";
    const eori = item.row.eori || "(missing-EORI)";
    const period = item.row.period || "(missing-period)";
    const groupKey = `${eori}|${period}|${unit}`;
    let grp = groupMap.get(groupKey);
    if (!grp) {
      grp = {
        groupKey,
        eori: item.row.eori,
        period: item.row.period,
        unit,
        rows: [],
        metadata: [],
        totalQuantity: "0",
      };
      groupMap.set(groupKey, grp);
    }
    grp.rows.push(item.row);
    grp.metadata.push(item.metadata);
    const q = item.row.mass && /^\d/.test(item.row.mass) ? new D(item.row.mass) : new D(0);
    grp.totalQuantity = new D(grp.totalQuantity).plus(q).toFixed();
  }

  // Partition each (eori, period, unit) group into <= 100-row chunks matching normalize() limit (P1-06)
  const groups: DeclarationGroup[] = [];
  for (const grp of groupMap.values()) {
    if (grp.rows.length <= 100) {
      groups.push(grp);
    } else {
      const parts = Math.ceil(grp.rows.length / 100);
      warnings.push(
        `Group ${grp.eori || "Missing EORI"} · ${grp.period || "Missing period"} had ${grp.rows.length} rows and was partitioned into ${parts} declarations of ≤ 100 rows each.`,
      );
      for (let p = 0; p < parts; p++) {
        const sliceRows = grp.rows.slice(p * 100, (p + 1) * 100);
        const sliceMeta = grp.metadata.slice(p * 100, (p + 1) * 100);
        const qty = sliceRows
          .reduce(
            (acc, r) =>
              acc.plus(r.mass && /^\d/.test(r.mass) ? new D(r.mass) : new D(0)),
            new D(0),
          )
          .toFixed();
        groups.push({
          ...grp,
          groupKey: `${grp.groupKey}#part-${p + 1}-of-${parts}`,
          rows: sliceRows,
          metadata: sliceMeta,
          totalQuantity: qty,
        });
      }
    }
  }

  return {
    sourceFormat,
    fileName: options.fileName,
    detectedDelimiter: options.detectedDelimiter,
    detectedLocale,
    totalRowsDetected: items.length,
    counts: {
      inScope: items.filter((i) => i.bucket === "inScope").length,
      exempt: items.filter((i) => i.bucket === "exempt").length,
      outOfScope: items.filter((i) => i.bucket === "outOfScope").length,
      needsReview: items.filter((i) => i.bucket === "needsReview").length,
    },
    reconciliation: {
      inScopeTonnes: inScopeTonnes.toFixed(),
      inScopeElectricityMwh: inScopeElectricityMwh.toFixed(),
      exemptTonnes: exemptTonnes.toFixed(),
      outOfScopeTonnes: outOfScopeTonnes.toFixed(),
    },
    normalizations,
    warnings,
    groups,
    items,
  };
}

function sheetToGrid(sheet: ExtractedSheet): {
  headers: string[];
  rows: string[][];
  staleWarnings: string[];
} | null {
  const staleWarnings: string[] = [];
  // Scan first 25 rows to locate a header row with >= 2 recognized CBAM/customs aliases
  let headerIdx = -1;
  let maxCol = 0;
  for (let i = 0; i < Math.min(25, sheet.rows.length); i++) {
    let matches = 0;
    for (const c of sheet.rows[i]) {
      if (HEADER_ALIASES[normHeader(c.value)]) matches++;
      if (c.col > maxCol) maxCol = c.col;
    }
    if (matches >= 2) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return null;

  const headerRow = new Array<string>(maxCol + 1).fill("");
  for (const c of sheet.rows[headerIdx]) {
    if (c.col <= maxCol) headerRow[c.col] = c.value;
  }

  const dataRows: string[][] = [];
  for (let i = headerIdx + 1; i < sheet.rows.length; i++) {
    const arr = new Array<string>(maxCol + 1).fill("");
    for (const c of sheet.rows[i]) {
      if (c.col > maxCol) continue;
      if (c.formulaError || c.formulaUncached) {
        staleWarnings.push(
          `Sheet "${sheet.name}" cell ${c.ref} has an unresolved or errored formula (${c.value || "uncached"}) — left blank for review.`,
        );
        arr[c.col] = "";
      } else {
        arr[c.col] = c.value;
      }
    }
    if (arr.some((v) => v.trim() !== "")) dataRows.push(arr);
  }
  return { headers: headerRow, rows: dataRows, staleWarnings };
}

function extractInstDataDefaults(sheet?: ExtractedSheet): Partial<Row> {
  if (!sheet) return {};
  const defaults: Partial<Row> = {};
  for (const r of sheet.rows) {
    for (let i = 0; i < r.length - 1; i++) {
      const k = r[i].value.toLowerCase();
      const v = r[i + 1].value.trim();
      if (!v) continue;
      if (!defaults.operator && /name of the installation|operator/.test(k)) {
        defaults.operator = v;
      } else if (!defaults.installation && /installation id|un\/?locode/.test(k)) {
        defaults.installation = v;
      } else if (!defaults.origin && /country/.test(k)) {
        const iso = resolveCountryIso2(v);
        if (iso) defaults.origin = iso;
      }
    }
  }
  return defaults;
}

export function ingestXlsx(
  bytes: Uint8Array,
  fileName?: string,
  localeHint: LocaleHint = "auto",
): IntakeReport {
  const wb = parseXlsxSelective(bytes);
  const adapterFormatMap: Record<WorkbookAdapterKind, IntakeReport["sourceFormat"]> = {
    "ec-definitive-v1": "xlsx-ec-definitive-v1",
    "ec-transitional": "xlsx-ec-transitional",
    "generic-customs": "xlsx-generic",
  };

  const instSheet = wb.extractedSheets.find(
    (s) => s.name.toLowerCase() === "a_instdata",
  );
  const defaultMeta = extractInstDataDefaults(instSheet);

  const recognizedSheets: { name: string; grid: NonNullable<ReturnType<typeof sheetToGrid>> }[] = [];
  for (const sheet of wb.extractedSheets) {
    if (sheet.name.toLowerCase() === "a_instdata") continue;
    const grid = sheetToGrid(sheet);
    if (grid && grid.rows.length > 0) {
      recognizedSheets.push({ name: sheet.name, grid });
    }
  }

  if (recognizedSheets.length > 0) {
    const primary = recognizedSheets[0];
    const extraSheetWarnings =
      recognizedSheets.length > 1
        ? [
            `Additional shipment worksheet(s) detected (${recognizedSheets
              .slice(1)
              .map((s) => `${s.name}: ${s.grid.rows.length} rows`)
              .join(", ")}) — loaded "${primary.name}" first.`,
          ]
        : [];
    return buildReportFromTable(
      primary.grid.headers,
      primary.grid.rows,
      adapterFormatMap[wb.adapter],
      localeHint,
      {
        fileName,
        sheetName: primary.name,
        initialWarnings: [
          ...wb.warnings,
          ...primary.grid.staleWarnings,
          ...extraSheetWarnings,
        ],
        defaultMeta,
      },
    );
  }

  throw new Error(
    `No recognized CBAM or customs goods table found in workbook (${wb.sheetNames.slice(0, 8).join(", ")}). Ensure a sheet includes column headers such as CN code, Country of origin, and Net mass.`,
  );
}

export function ingestCsvOrText(
  rawText: string,
  fileName?: string,
  localeHint: LocaleHint = "auto",
): IntakeReport {
  const cleaned = rawText.replace(/^\uFEFF/, "").trim();
  if (!cleaned) throw new Error("Uploaded file is empty.");

  // 1. Strict EN 10204 mill certificate parser runs FIRST (100% preserved)
  const strictMill = millCertificate(cleaned);
  if (strictMill) {
    const items: TriagedItem[] = strictMill.rows.map((row, idx) => ({
      rowId: `lot-${idx + 1}`,
      bucket: "needsReview",
      row,
      metadata: {
        rowId: `lot-${idx + 1}`,
        sourceProvenance: {
          file: fileName,
          rowNumber: idx + 1,
          unitConversions: [`Lot ${strictMill.lots[idx]} converted kg -> t`],
        },
      },
      reasons: [
        "Mill certificate lot weights extracted; complete CN code, origin, EORI, period, and emissions.",
      ],
    }));
    return {
      sourceFormat: "mill-certificate",
      fileName,
      totalRowsDetected: items.length,
      counts: { inScope: 0, exempt: 0, outOfScope: 0, needsReview: items.length },
      reconciliation: {
        inScopeTonnes: "0",
        inScopeElectricityMwh: "0",
        exemptTonnes: "0",
        outOfScopeTonnes: "0",
      },
      normalizations: [`Extracted ${items.length} lot(s) from ${strictMill.plant}`],
      warnings: [strictMill.source],
      groups: [],
      items,
    };
  }

  // 2. JSON array / object
  if (/^[\[{]/.test(cleaned)) {
    const parsed = JSON.parse(cleaned);
    const arr = Array.isArray(parsed) ? parsed
      : Object.hasOwn(parsed, "rows") ? parsed.rows : [parsed];
    if (!Array.isArray(arr) || !arr.length ||
        !arr.every((x) => x && typeof x === "object" && !Array.isArray(x))) {
      throw new Error("Expected a shipment object, an array of shipments or a rows array.");
    }
    const headers = [...new Set(arr.flatMap((o) => Object.keys(o)))];
    if (!headers.some((h) => Object.hasOwn(HEADER_ALIASES, normHeader(h))))
      throw new Error("No shipment fields found. Use a rows array with fields such as eori, cn and mass.");
    const rows = arr.map((o) =>
      headers.map((h) => (o[h] == null ? "" : String(o[h]))),
    );
    return buildReportFromTable(headers, rows, "json", localeHint, { fileName });
  }

  // 3. Delimited CSV/TSV/semicolon/pipe (parse up to 502 records to detect >500 overflow without silent truncation)
  const delimiter = detectDelimiter(cleaned);
  const records = parse(cleaned, {
    delimiter,
    relax_column_count: true,
    skip_empty_lines: true,
    trim: true,
    to: 502,
  }) as string[][];

  if (records.length < 2) {
    throw new Error(
      "Could not detect a header row and data rows. Upload a .xlsx workbook, CSV/TSV with headers, or JSON.",
    );
  }
  const [headers, ...allRows] = records;
  const overflow = allRows.length > 500;
  const rows = overflow ? allRows.slice(0, 500) : allRows;
  const initialWarnings = overflow
    ? [
        "Upload exceeded 500 data rows and was capped at the first 500 rows. Split larger exports into multiple files so no shipment is omitted.",
      ]
    : [];
  return buildReportFromTable(headers, rows, "csv", localeHint, {
    fileName,
    detectedDelimiter: delimiter,
    initialWarnings,
  });
}

/**
 * Lightweight embedded-text PDF extractor (bounded, zero external binaries).
 * Explicitly detects encrypted or scanned/image-only PDFs rather than claiming OCR.
 */
export function extractEmbeddedPdfText(bytes: Uint8Array): {
  text: string;
  warnings: string[];
} {
  if (bytes.byteLength < 5 || new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
    throw new Error("File does not have a valid PDF header.");
  }
  const raw = new TextDecoder("latin1").decode(bytes);
  if (/\/Encrypt\b/.test(raw)) {
    throw new Error("Password-protected or encrypted PDFs cannot be processed.");
  }
  // Extract literal PDF text strings inside BT ... ET text blocks
  const blocks = raw.match(/BT[\s\S]{1,16000}?ET/g) || [];
  const chunks: string[] = [];
  for (const block of blocks.slice(0, 200)) {
    const literals = block.match(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g) || [];
    for (const lit of literals) {
      const inner = lit
        .slice(1, -1)
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\");
      if (inner.trim()) chunks.push(inner);
    }
  }
  const text = chunks.join(" ").replace(/\s{2,}/g, " ").trim();
  if (text.length < 20) {
    throw new Error(
      "No embedded text found in this PDF (it may be a scanned/image-only document). ClearCBAM does not run OCR; export as CSV/.xlsx or paste the mill certificate text.",
    );
  }
  return {
    text,
    warnings: [
      "Extracted embedded PDF text (scanned/image-only pages are not OCR'd). Verify all parsed figures.",
    ],
  };
}
