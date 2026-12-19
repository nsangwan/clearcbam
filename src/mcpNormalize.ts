import D from "decimal.js";
import { fields, type Row } from "./verifier";

const MAX_DEPTH = 6;
const MAX_JSON_CHARS = 200_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FIELD_SET = new Set<string>(fields);
const ZERO_DEFAULT_FIELDS = new Set<keyof Row>([
  "fuel",
  "precursorMass",
  "precursorEmissions",
  "defaultEmissions",
  "carbonPaid",
]);
const NUMERIC_FIELDS = new Set<keyof Row>([
  "mass",
  "direct",
  "fuel",
  "electricity",
  "gridFactor",
  "precursorMass",
  "precursorEmissions",
  "defaultEmissions",
  "carbonPaid",
  "see",
]);

const SINGLE_WRAPPER_KEYS = new Set([
  "declaration",
  "cbamdeclaration",
  "cbam",
  "payload",
  "data",
  "input",
  "inputs",
  "params",
  "parameters",
  "arguments",
  "args",
  "request",
  "body",
  "record",
  "shipment",
  "report",
  "qreport",
  "entry",
]);

const ARRAY_WRAPPER_KEYS = new Set([
  "goods",
  "importedgoods",
  "items",
  "lineitems",
  "rows",
  "records",
  "shipments",
  "declarations",
  "entries",
  "products",
  "commodities",
]);

const ALIAS_MAP: Record<string, keyof Row> = Object.assign(
  Object.create(null),
  {
    // eori
    eori: "eori",
    importereori: "eori",
    declaranteori: "eori",
    eorinumber: "eori",
    eoriid: "eori",
    eoricode: "eori",
    declaranteorinumber: "eori",
    importereorinumber: "eori",
    declarantid: "eori",
    importerid: "eori",
    euimportereori: "eori",
    // period
    period: "period",
    reportingperiod: "period",
    cbamperiod: "period",
    quarter: "period",
    reportingquarter: "period",
    year: "period",
    reportingyear: "period",
    declarationperiod: "period",
    taxperiod: "period",
    // origin
    origin: "origin",
    countryoforigin: "origin",
    origincountry: "origin",
    productioncountry: "origin",
    countryofproduction: "origin",
    country: "origin",
    countrycode: "origin",
    origincountrycode: "origin",
    isocountry: "origin",
    exportcountry: "origin",
    sourcecountry: "origin",
    // cn
    cn: "cn",
    cncode: "cn",
    commoditycode: "cn",
    hscode: "cn",
    harmonizedcode: "cn",
    tariffcode: "cn",
    combinednomenclature: "cn",
    combinednomenclaturecode: "cn",
    cn8: "cn",
    cn8code: "cn",
    goodscode: "cn",
    productcode: "cn",
    // installation
    installation: "installation",
    installationid: "installation",
    installationcode: "installation",
    facilityid: "installation",
    plantid: "installation",
    millid: "installation",
    siteid: "installation",
    productionsiteid: "installation",
    productioninstallationid: "installation",
    productioninstallation: "installation",
    facility: "installation",
    plant: "installation",
    // operator
    operator: "operator",
    operatorname: "operator",
    milloperator: "operator",
    installationoperator: "operator",
    producer: "operator",
    producername: "operator",
    manufacturer: "operator",
    manufacturername: "operator",
    supplier: "operator",
    suppliername: "operator",
    mill: "operator",
    millname: "operator",
    facilityoperator: "operator",
    companyname: "operator",
    // mass
    mass: "mass",
    netmass: "mass",
    netmasstonnes: "mass",
    netmassint: "mass",
    netmassmwh: "mass",
    quantity: "mass",
    quantitytonnes: "mass",
    quantitymwh: "mass",
    tonnes: "mass",
    metrictonnes: "mass",
    weight: "mass",
    weighttonnes: "mass",
    netweight: "mass",
    netweighttonnes: "mass",
    importedquantity: "mass",
    importedmass: "mass",
    volume: "mass",
    // direct
    direct: "direct",
    directemissions: "direct",
    directemissionstco2e: "direct",
    directtco2e: "direct",
    directco2: "direct",
    directco2e: "direct",
    directproductionemissions: "direct",
    scope1: "direct",
    scope1emissions: "direct",
    directembeddedemissions: "direct",
    // fuel
    fuel: "fuel",
    fuelmwh: "fuel",
    fuelenergy: "fuel",
    fuelenergymwh: "fuel",
    fuelconsumption: "fuel",
    fuelconsumptionmwh: "fuel",
    fuelinput: "fuel",
    fuelinputmwh: "fuel",
    // electricity
    electricity: "electricity",
    electricitymwh: "electricity",
    electricityconsumption: "electricity",
    electricityconsumptionmwh: "electricity",
    electricityconsumed: "electricity",
    electricityconsumedmwh: "electricity",
    electricityused: "electricity",
    electricityusedmwh: "electricity",
    powermwh: "electricity",
    elec: "electricity",
    elecmwh: "electricity",
    // gridFactor
    gridfactor: "gridFactor",
    gridemissionfactor: "gridFactor",
    gridemissionsfactor: "gridFactor",
    electricityemissionfactor: "gridFactor",
    electricityemissionsfactor: "gridFactor",
    emissionfactor: "gridFactor",
    emissionsfactor: "gridFactor",
    gridfactorco2: "gridFactor",
    gridfactortco2emwh: "gridFactor",
    indirectemissionfactor: "gridFactor",
    efgrid: "gridFactor",
    gridef: "gridFactor",
    // precursorMass
    precursormass: "precursorMass",
    precursortonnes: "precursorMass",
    precursormasstonnes: "precursorMass",
    precursorquantity: "precursorMass",
    precursorinput: "precursorMass",
    precursorinputtonnes: "precursorMass",
    precursorinputs: "precursorMass",
    precursorweight: "precursorMass",
    // precursorEmissions
    precursoremissions: "precursorEmissions",
    precursoremissionstco2e: "precursorEmissions",
    precursortco2e: "precursorEmissions",
    precursorembeddedemissions: "precursorEmissions",
    totalprecursoremissions: "precursorEmissions",
    // defaultEmissions
    defaultemissions: "defaultEmissions",
    defaultemissionstco2e: "defaultEmissions",
    defaulttco2e: "defaultEmissions",
    unverifiedemissions: "defaultEmissions",
    unverifiedprecursoremissions: "defaultEmissions",
    estimatedemissions: "defaultEmissions",
    estimatedprecursoremissions: "defaultEmissions",
    defaultvalueemissions: "defaultEmissions",
    defaultprecursoremissions: "defaultEmissions",
    defaults: "defaultEmissions",
    // carbonPaid
    carbonpaid: "carbonPaid",
    carbonpaideur: "carbonPaid",
    foreigncarbonpaid: "carbonPaid",
    foreigncarbonpaideur: "carbonPaid",
    foreigncarbonpricepaid: "carbonPaid",
    carbonpricepaid: "carbonPaid",
    carbonpricepaideur: "carbonPaid",
    carbonprice: "carbonPaid",
    carbonpayment: "carbonPaid",
    carbonpaymenteur: "carbonPaid",
    carbontaxpaid: "carbonPaid",
    // proof
    proof: "proof",
    paymentproof: "proof",
    carbonpaymentproof: "proof",
    carbonpaidproof: "proof",
    evidenceref: "proof",
    evidencereference: "proof",
    paymentevidence: "proof",
    paymentreference: "proof",
    receipt: "proof",
    receiptid: "proof",
    proofofpayment: "proof",
    proofref: "proof",
    proofreference: "proof",
    carbonproof: "proof",
    // see
    see: "see",
    reportedsee: "see",
    seetotal: "see",
    specificembeddedemissions: "see",
    reportedspecificembeddedemissions: "see",
    embeddedemissionsintensity: "see",
    emissionintensity: "see",
    emissionsintensity: "see",
    intensity: "see",
    seescore: "see",
  },
);

const LOOKUP_CN_ALIASES = new Set([
  "cn",
  "cncode",
  "commoditycode",
  "hscode",
  "harmonizedcode",
  "tariffcode",
  "combinednomenclature",
  "combinednomenclaturecode",
  "cn8",
  "cn8code",
  "goodscode",
  "productcode",
  "code",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isSafeOwnKey(obj: Record<string, unknown>, key: string): boolean {
  return (
    !FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key)
  );
}

/**
 * Linear-time JSON / fenced-JSON parser with bounded recursion depth.
 * Avoids regex backtracking on untrusted input.
 */
export function safeParseJsonString(
  raw: string,
  depth = 0,
): unknown | undefined {
  if (depth > MAX_DEPTH || raw.length > MAX_JSON_CHARS) return undefined;
  let candidate = raw.trim();
  if (!candidate) return undefined;

  if (candidate.startsWith("```")) {
    const firstNewline = candidate.indexOf("\n");
    const lastFence = candidate.lastIndexOf("```");
    if (firstNewline !== -1 && lastFence > firstNewline) {
      candidate = candidate.slice(firstNewline + 1, lastFence).trim();
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const objStart = candidate.indexOf("{");
    const arrStart = candidate.indexOf("[");
    let start = -1;
    let end = -1;
    if (objStart !== -1 && (arrStart === -1 || objStart < arrStart)) {
      start = objStart;
      end = candidate.lastIndexOf("}");
    } else if (arrStart !== -1) {
      start = arrStart;
      end = candidate.lastIndexOf("]");
    }
    if (start === -1 || end <= start) return undefined;
    try {
      parsed = JSON.parse(candidate.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }

  if (typeof parsed === "string") {
    return safeParseJsonString(parsed, depth + 1);
  }
  return parsed;
}

function coerceValue(field: keyof Row, val: string | number): string {
  let s: string;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return String(val);
    s = new D(val).toFixed();
  } else {
    s = val.trim();
  }
  if (!s) return "";

  if (NUMERIC_FIELDS.has(field)) {
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
      s = s.replaceAll(",", "");
    }
    return s;
  }
  if (field === "eori") {
    return s.toUpperCase().replace(/\s+/g, "");
  }
  if (field === "origin") {
    return s.toUpperCase();
  }
  if (field === "cn") {
    const compact = s.replace(/[\s.]+/g, "");
    return /^\d+$/.test(compact) ? compact : s;
  }
  if (field === "period") {
    const upper = s.toUpperCase();
    const yq = upper.match(/^(\d{4})[\s_-]*(Q[1-4])$/);
    if (yq) return `${yq[1]}-${yq[2]}`;
    const qy = upper.match(/^(Q[1-4])[\s_-]*(\d{4})$/);
    if (qy) return `${qy[2]}-${qy[1]}`;
    return upper;
  }
  return s;
}

type PartialFields = Partial<Record<keyof Row, string>>;

function setIfMissing(
  target: PartialFields,
  field: keyof Row,
  val: unknown,
): void {
  if (target[field] !== undefined && target[field] !== "") return;
  if (typeof val === "string" || typeof val === "number") {
    const coerced = coerceValue(field, val);
    if (coerced !== "") target[field] = coerced;
  }
}

function extractNestedGroup(
  groupKey: string,
  group: Record<string, unknown>,
  aliased: PartialFields,
  depth: number,
): void {
  const pick = (keys: string[], field: keyof Row) => {
    for (const k of Object.keys(group)) {
      if (!isSafeOwnKey(group, k)) continue;
      if (keys.includes(normalizeKey(k))) {
        setIfMissing(aliased, field, group[k]);
      }
    }
  };

  if (groupKey === "declarant" || groupKey === "importer") {
    pick(["eori", "id", "number", "eorinumber", "eoriid", "eoricode"], "eori");
    return;
  }
  if (
    groupKey === "installation" ||
    groupKey === "facility" ||
    groupKey === "mill" ||
    groupKey === "plant" ||
    groupKey === "site" ||
    groupKey === "productionsite"
  ) {
    pick(["id", "installationid", "code", "facilityid", "siteid"], "installation");
    pick(
      ["operator", "operatorname", "name", "company", "companyname", "mill"],
      "operator",
    );
    return;
  }
  if (
    groupKey === "operator" ||
    groupKey === "producer" ||
    groupKey === "manufacturer" ||
    groupKey === "supplier"
  ) {
    pick(
      ["name", "operator", "operatorname", "company", "companyname", "legalname"],
      "operator",
    );
    return;
  }
  if (
    groupKey === "indirectemissions" ||
    groupKey === "indirect" ||
    groupKey === "electricity"
  ) {
    pick(
      [
        "mwh",
        "electricity",
        "electricitymwh",
        "consumption",
        "consumptionmwh",
        "quantity",
        "value",
      ],
      "electricity",
    );
    pick(
      ["gridfactor", "emissionfactor", "emissionsfactor", "factor"],
      "gridFactor",
    );
    return;
  }
  if (groupKey === "precursors" || groupKey === "precursor") {
    pick(
      ["tonnes", "mass", "quantity", "precursormass", "precursortonnes"],
      "precursorMass",
    );
    pick(
      ["emissions", "totalemissions", "precursoremissions"],
      "precursorEmissions",
    );
    pick(
      ["defaults", "defaultemissions", "unverified", "unverifiedemissions"],
      "defaultEmissions",
    );
    return;
  }
  if (
    groupKey === "carbonprice" ||
    groupKey === "carbonpayment" ||
    groupKey === "carbonpaid" ||
    groupKey === "carbon"
  ) {
    pick(["paid", "amount", "eur", "amounteur", "carbonpaid", "value"], "carbonPaid");
    pick(["proof", "evidence", "reference", "receipt", "proofref"], "proof");
    return;
  }
  if (groupKey === "quantity" || groupKey === "mass" || groupKey === "netmass") {
    pick(["value", "amount", "tonnes", "mwh", "mass", "netmass"], "mass");
    return;
  }
  if (groupKey === "directemissions" || groupKey === "direct") {
    pick(["value", "amount", "tco2e", "emissions", "direct"], "direct");
    return;
  }
  if (groupKey === "fuel" || groupKey === "fuelenergy") {
    pick(["value", "amount", "mwh", "fuel"], "fuel");
    return;
  }
  if (
    groupKey === "emissions" ||
    groupKey === "embeddedemissions" ||
    groupKey === "commodity" ||
    groupKey === "product" ||
    groupKey === "good" ||
    groupKey === "details" ||
    groupKey === "metadata" ||
    groupKey === "summary"
  ) {
    const nested = extractCanonicalFields(group, depth + 1);
    for (const f of fields) {
      if (nested[f] !== undefined && nested[f] !== "") {
        setIfMissing(aliased, f, nested[f]);
      }
    }
  }
}

function extractCanonicalFields(
  obj: Record<string, unknown>,
  depth = 0,
): PartialFields {
  const canonical: PartialFields = Object.create(null);
  const aliased: PartialFields = Object.create(null);
  const nested: PartialFields = Object.create(null);
  if (depth > MAX_DEPTH) return canonical;

  for (const key of Object.keys(obj)) {
    if (!isSafeOwnKey(obj, key)) continue;
    const val = obj[key];
    if (val === null || val === undefined) continue;

    if (
      FIELD_SET.has(key) &&
      (typeof val === "string" || typeof val === "number")
    ) {
      const f = key as keyof Row;
      const coerced = coerceValue(f, val);
      if (coerced !== "") canonical[f] = coerced;
      continue;
    }

    const nk = normalizeKey(key);
    if (isPlainObject(val)) {
      extractNestedGroup(nk, val, nested, depth);
      continue;
    }

    if (typeof val === "string" || typeof val === "number") {
      const target = ALIAS_MAP[nk];
      if (target) setIfMissing(aliased, target, val);
    }
  }

  const merged: PartialFields = Object.create(null);
  for (const f of fields) {
    if (canonical[f] !== undefined && canonical[f] !== "") {
      merged[f] = canonical[f];
    } else if (aliased[f] !== undefined && aliased[f] !== "") {
      merged[f] = aliased[f];
    } else if (nested[f] !== undefined && nested[f] !== "") {
      merged[f] = nested[f];
    }
  }
  return merged;
}

function mergeWithParent(
  parent: PartialFields,
  child: PartialFields,
): PartialFields {
  const out: PartialFields = Object.create(null);
  for (const f of fields) {
    if (child[f] !== undefined && child[f] !== "") out[f] = child[f];
    else if (parent[f] !== undefined && parent[f] !== "") out[f] = parent[f];
  }
  return out;
}

function unwrapToPartials(
  input: unknown,
  parentContext: PartialFields,
  depth = 0,
): PartialFields[] | null {
  if (depth > MAX_DEPTH) return null;

  if (typeof input === "string") {
    const parsed = safeParseJsonString(input, depth);
    if (parsed === undefined) return null;
    return unwrapToPartials(parsed, parentContext, depth + 1);
  }

  if (Array.isArray(input)) {
    if (!input.length || input.length > 100) {
      throw new Error("Expected 1–100 goods");
    }
    const out: PartialFields[] = [];
    for (const item of input) {
      const unwrapped = unwrapToPartials(item, parentContext, depth + 1);
      if (!unwrapped || !unwrapped.length) {
        throw new Error("Expected declaration objects");
      }
      out.push(...unwrapped);
      if (out.length > 100) throw new Error("Expected 1–100 goods");
    }
    return out;
  }

  if (!isPlainObject(input)) return null;

  // Collect non-wrapper fields on this object as context for any nested wrapper.
  const ownKeys = Object.keys(input).filter((k) => isSafeOwnKey(input, k));
  let arrayWrapperKey: string | undefined;
  let arrayWrapperVal: unknown;
  let singleWrapperKey: string | undefined;
  let singleWrapperVal: unknown;

  const parseStringContainer = (s: string): unknown | undefined => {
    const parsed = safeParseJsonString(s, depth + 1);
    if (isPlainObject(parsed)) return parsed;
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every(
        (el) => isPlainObject(el) || Array.isArray(el) || typeof el === "string",
      )
    ) {
      return parsed;
    }
    return undefined;
  };

  for (const k of ownKeys) {
    const nk = normalizeKey(k);
    const v = input[k];
    if (v === null || v === undefined) continue;
    if (!arrayWrapperKey && ARRAY_WRAPPER_KEYS.has(nk)) {
      if (Array.isArray(v) || isPlainObject(v)) {
        arrayWrapperKey = k;
        arrayWrapperVal = v;
      } else if (typeof v === "string") {
        const container = parseStringContainer(v);
        if (container !== undefined) {
          arrayWrapperKey = k;
          arrayWrapperVal = container;
        }
      }
    }
    if (!singleWrapperKey && SINGLE_WRAPPER_KEYS.has(nk)) {
      if (isPlainObject(v) || Array.isArray(v)) {
        singleWrapperKey = k;
        singleWrapperVal = v;
      } else if (typeof v === "string") {
        const container = parseStringContainer(v);
        if (container !== undefined) {
          singleWrapperKey = k;
          singleWrapperVal = container;
        }
      }
    }
  }

  const wrapperKey = arrayWrapperKey ?? singleWrapperKey;
  if (wrapperKey !== undefined) {
    const wrapperVal =
      arrayWrapperKey !== undefined ? arrayWrapperVal : singleWrapperVal;
    const siblings: Record<string, unknown> = Object.create(null);
    for (const k of ownKeys) {
      if (k !== wrapperKey) siblings[k] = input[k];
    }
    const nextParent = mergeWithParent(
      parentContext,
      extractCanonicalFields(siblings, depth),
    );
    return unwrapToPartials(wrapperVal, nextParent, depth + 1);
  }

  return [mergeWithParent(parentContext, extractCanonicalFields(input, depth))];
}

function finalizeRow(partial: PartialFields): Row {
  const row = {} as Row;
  for (const k of fields) {
    const v = partial[k];
    row[k] =
      v !== undefined && v !== ""
        ? v
        : ZERO_DEFAULT_FIELDS.has(k)
          ? "0"
          : "";
  }
  return row;
}

/**
 * Normalize MCP `verify_and_compile_cbam_declaration` arguments into canonical Row[].
 * Returns `null` when arguments are missing or cannot be parsed into an object/array.
 */
export function normalizeMcpDeclarationArgs(rawArgs: unknown): Row[] | null {
  const partials = unwrapToPartials(rawArgs, Object.create(null), 0);
  if (!partials) return null;
  if (!partials.length || partials.length > 100) {
    throw new Error("Expected 1–100 goods");
  }
  return partials.map(finalizeRow);
}

/**
 * Normalize MCP `lookup_cbam_cn_code_rules` arguments into `{ cn }`.
 * Returns `null` when arguments are missing or cannot be parsed into an object.
 */
export function normalizeMcpLookupArgs(
  rawArgs: unknown,
  depth = 0,
): { cn: string } | null {
  if (depth > MAX_DEPTH) return null;

  if (typeof rawArgs === "string") {
    const parsed = safeParseJsonString(rawArgs, depth);
    if (parsed === undefined) return null;
    return normalizeMcpLookupArgs(parsed, depth + 1);
  }

  if (!isPlainObject(rawArgs)) return null;

  // Prefer canonical `cn` if directly present.
  if (
    isSafeOwnKey(rawArgs, "cn") &&
    (typeof rawArgs.cn === "string" || typeof rawArgs.cn === "number")
  ) {
    return { cn: coerceValue("cn", rawArgs.cn) };
  }

  const ownKeys = Object.keys(rawArgs).filter((k) => isSafeOwnKey(rawArgs, k));

  // Second priority: top-level CN aliases.
  for (const key of ownKeys) {
    const val = rawArgs[key];
    if (val === null || val === undefined) continue;
    if (
      LOOKUP_CN_ALIASES.has(normalizeKey(key)) &&
      (typeof val === "string" || typeof val === "number")
    ) {
      return { cn: coerceValue("cn", val) };
    }
  }

  // Third priority: nested wrapper objects or stringified JSON containers.
  for (const key of ownKeys) {
    const val = rawArgs[key];
    if (val === null || val === undefined) continue;
    const nk = normalizeKey(key);
    if (
      (SINGLE_WRAPPER_KEYS.has(nk) ||
        nk === "commodity" ||
        nk === "product" ||
        nk === "good") &&
      (isPlainObject(val) || typeof val === "string")
    ) {
      const inner = normalizeMcpLookupArgs(val, depth + 1);
      if (inner && inner.cn) return inner;
    }
  }

  return { cn: "" };
}
