import D from "decimal.js";
import countries from "i18n-iso-countries";
import codes from "./codes.json";
import { parse } from "csv-parse/browser/esm/sync";

D.set({ precision: 70 });
const eu =
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(
    " ",
  );
export function category(c: string) {
  if (!codes.includes(c)) return null;
  const special: Record<string, string> = {
    "2507": "Calcined clay",
    "2523": c.startsWith("25231")
      ? "Cement clinker"
      : c.startsWith("25233")
        ? "Aluminous cement"
        : "Cement",
    "2601": "Sintered ore",
    "2716": "Electricity",
    "2804": "Hydrogen",
    "2808": "Nitric acid",
    "2814": "Ammonia",
    "7201": "Pig iron",
    "7202": c.startsWith("72021")
      ? "FeMn"
      : c.startsWith("72024")
        ? "FeCr"
        : "FeNi",
    "7203": "Direct reduced iron",
    "7206": "Crude steel",
    "7207": "Crude steel",
    "7601": "Unwrought aluminium",
  };
  return (
    special[c.slice(0, 4)] ??
    (c.startsWith("76")
      ? "Aluminium products"
      : c.startsWith("7")
        ? "Iron or steel products"
        : c.startsWith("31021")
          ? "Urea"
          : "Mixed fertilisers")
  );
}
export const sample = {
  eori: "NL123456789",
  period: "2026-Q4",
  origin: "IN",
  cn: "73181588",
  installation: "IN-PN-042",
  operator: "Deccan Fasteners",
  mass: "100",
  direct: "120",
  fuel: "250",
  electricity: "40",
  gridFactor: "0.5",
  precursorMass: "80",
  precursorEmissions: "40",
  defaultEmissions: "10",
  carbonPaid: "0",
  proof: "",
  see: "1.8",
};
export type Row = typeof sample;
export const fields = Object.keys(sample) as (keyof Row)[];
export const samples = [
  sample,
  {
    ...sample,
    origin: "TR",
    cn: "76042100",
    installation: "TR-IZ-015",
    operator: "Izmir Profiles",
    mass: "50",
    direct: "65",
    see: "2.5",
  },
  { ...sample, defaultEmissions: "40" },
  {
    ...sample,
    cn: "25232900",
    origin: "TR",
    operator: "Mersin Cement",
    installation: "TR-ME-021",
    direct: "35",
    electricity: "10",
    see: "0.8",
  },
  {
    ...sample,
    cn: "31021012",
    operator: "Gujarat Urea",
    installation: "IN-GJ-017",
    direct: "140",
    see: "2",
  },
];
const numeric = (s: string) => /^\d{1,10}(\.\d{1,9})?$/.test(s);
const dec = (s: string) => new D(numeric(s) ? s : 0);
const name = (s: string) =>
  !!s && s.length <= 180 && !/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(s);
export function check(r: Row) {
  const mass = dec(r.mass),
    indirect = dec(r.electricity).times(dec(r.gridFactor)),
    total = indirect.plus(dec(r.direct)).plus(dec(r.precursorEmissions)),
    unit = category(r.cn);
  const intensity = mass.gt(0) ? total.div(mass) : new D(0);
  const rules: [boolean, string][] = [
    [
      /^[A-Z]{2}[A-Z0-9]{3,15}$/.test(r.eori),
      "Use a two-letter EORI prefix and 3–15 alphanumeric characters.",
    ],
    [
      eu.includes(r.eori.slice(0, 2)) || r.eori.startsWith("XI"),
      "Check the EORI issuing country.",
    ],
    [
      /^20(2[6-9]|[3-9]\d)(-Q[1-4])?$/.test(r.period),
      "Use a year from 2026 or a quarter like 2026-Q4.",
    ],
    [
      /^[A-Z]{2}$/.test(r.origin) && !!countries.alpha2ToAlpha3(r.origin),
      "Use an ISO alpha-2 origin.",
    ],
    [
      ![...eu, "NO", "CH", "LI", "IS"].includes(r.origin),
      "EU or exempt origin. Check the country of production.",
    ],
    [/^\d{8}$/.test(r.cn), "Enter eight CN digits."],
    [!!unit, "No CBAM category found for this code."],
    [name(r.installation), "Enter a valid installation ID."],
    [name(r.operator), "Enter the mill operator."],
    [mass.gt(0), "Enter positive net tonnes or MWh for electricity."],
    [numeric(r.direct), "Supply nonnegative direct tCO2e."],
    [numeric(r.fuel), "Fuel must be nonnegative MWh."],
    [numeric(r.electricity), "Supply nonnegative electricity MWh."],
    [numeric(r.gridFactor), "Supply a nonnegative grid factor in tCO2e/MWh."],
    [numeric(r.precursorMass), "Check precursor tonnes."],
    [
      numeric(r.precursorEmissions) &&
        (!dec(r.precursorEmissions).gt(0) || dec(r.precursorMass).gt(0)),
      "Provide precursor emissions and corresponding tonnes.",
    ],
    [
      numeric(r.defaultEmissions) &&
        dec(r.defaultEmissions).lte(dec(r.precursorEmissions)),
      "Enter unverified default emissions in tCO2e from supplier records, from 0 up to total precursor emissions.",
    ],
    [
      !/^202[67]/.test(r.period) ||
        dec(r.defaultEmissions).lte(total.times(".2")),
      "CBAM-DEF-20PCT · Unverified defaults exceed 20% of embedded emissions. Review estimates.",
    ],
    [numeric(r.carbonPaid), "Enter net foreign carbon paid as a nonnegative EUR amount without a currency symbol. Reference proof for a positive amount."],
    [
      (!r.proof || name(r.proof)) &&
        (!dec(r.carbonPaid).gt(0) || name(r.proof)),
      "Reference proof of carbon payment.",
    ],
    [!r.see || numeric(r.see), "Check reported specific embedded emissions."],
    [
      !r.see ||
        total.minus(dec(r.see).times(mass)).abs().lte(mass.times(".001")),
      "Reported intensity differs by more than 0.001.",
    ],
  ];
  return {
    category: unit,
    indirect: indirect.toFixed(),
    total: total.toFixed(),
    intensity: intensity.toDecimalPlaces(9).toFixed(),
    errors: rules.flatMap(([ok, message], i) =>
      ok ? [] : [{ id: "CBAM-" + String(i + 1).padStart(2, "0"), message }],
    ),
  };
}
export function normalize(input: any): Row[] {
  const items = Array.isArray(input) ? input : [input];
  if (!items.length || items.length > 100) throw Error("Expected 1–100 goods");
  return items.map((x) => {
    const r = {} as Row;
    for (const k of fields) {
      const v =
        x[k] ??
        ([
          "fuel",
          "precursorMass",
          "precursorEmissions",
          "defaultEmissions",
          "carbonPaid",
        ].includes(k)
          ? "0"
          : "");
      r[k] = ["string", "number"].includes(typeof v) ? String(v).trim() : "";
    }
    return r;
  });
}
export function extract(s: string) {
  s = s.trim();
  if (/^[\[{]/.test(s)) return normalize(JSON.parse(s));
  return parseRecords(s);
}
function parseRecords(s: string, batch = false) {
  const keys: Record<string, string> = {
    importereori: "eori",
    reportingperiod: "period",
    countryoforigin: "origin",
    cncode: "cn",
    commoditycode: "cn",
    installationid: "installation",
    netmasstonnes: "mass",
    netmass: "mass",
    tonnes: "mass",
    directemissionstco2e: "direct",
    directemissions: "direct",
    electricitymwh: "electricity",
    gridemissionfactor: "gridFactor",
    fuelmwh: "fuel",
    precursortonnes: "precursorMass",
    foreigncarbonpricepaid: "carbonPaid",
    seetotal: "see",
  };
  for (const k of fields) keys[k.toLowerCase()] = k;
  const key = (v: string) =>
    keys[v.toLowerCase().replace(/[^a-z0-9]/g, "")] || "_";
  if (!batch && /^[^,\n:=]+[:=]/.test(s))
    return normalize(
      Object.fromEntries(
        s.split(/[;\n]/).map((l) => {
          const [a, ...b] = l.split(/[:=]/);
          return [key(a), b.join(":")];
        }),
      ),
    );
  return normalize(
    parse(s, {
      // Read one extra record to detect overflow without parsing a huge batch.
      ...(batch && { to: 26 }),
      columns: (a: string[]) => {
        const headers = a.map(key);
        const known = headers.filter((h) => h !== "_");
        if (batch && (!known.length || new Set(known).size !== known.length))
          throw Error("Invalid headers");
        return headers;
      },
      trim: true,
      skip_empty_lines: true,
    }),
  );
}

export const isSampleRow = (row: Row) =>
  samples.some((preset) => fields.every((key) => preset[key] === row[key]));

export function verifyBatch(raw: string, jsonBody: boolean) {
  let rows: Row[];
  if (jsonBody) {
    const data = JSON.parse(raw);
    if (
      !Array.isArray(data) ||
      data.some((row) => !row || typeof row !== "object" || Array.isArray(row))
    )
      throw Error("Expected row objects");
    rows = normalize(data);
  } else {
    rows = parseRecords(raw.trim(), true);
  }
  if (rows.length > 25) throw Error("Batch too large");
  const results = rows.map((row, i) => ({
    row: i + 1,
    cn: row.cn,
    intensityUnit: row.cn === "27160000" ? "tCO2e/MWh" : "tCO2e/t",
    ...check(row),
  }));
  return {
    rows,
    sampleOnly: rows.every(isSampleRow),
    results,
    total: D.sum(...results.map((r) => r.total)).toFixed(),
    unit: "tCO2e",
    flagged: results.filter((r) => r.errors.length).length,
  };
}

// EN 10204 certificates with a separate lot-indexed net weight table.
// A plant name is not an installation ID or proof of customs origin.
export function millCertificate(text: string) {
  if (!text.startsWith("Inspection Certificate")) return;
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  if (
    lines[0] !== "Inspection Certificate" ||
    !/^.{1,120} Plant$/.test(lines[1]) ||
    !/^According to EN 10204, *type 3\.1$/i.test(lines[2]) ||
    !/^.{1,180}$/.test(lines[3]) ||
    lines[4] !== "Certified Material Test Report" ||
    lines.filter((line) => line.endsWith("Net Weight")).length !== 1 ||
    text.includes("\f")
  )
    return;

  const start = lines.findIndex((line) => line.endsWith("Net Weight")) + 1;
  const end = lines.findIndex((line) => /^Certified by\s/.test(line));
  if (end <= start) return;
  const lots = new Set<string>();
  const rows: Row[] = [];
  for (const line of lines.slice(start, end)) {
    if (!line) continue;
    const match =
      /^([A-Z0-9-]{3,32})[:：]\s*(\d{1,3}(?:,\d{3}){1,4}|\d{1,13})(?:\.(\d{1,6}))?\s*kg$/i.exec(
        line,
      );
    if (!match || lots.has(match[1]) || lots.size >= 100) return;
    const [, lot, kg, fraction = "0"] = match;
    const tonnes = new D(kg.replaceAll(",", "") + "." + fraction).div(1000);
    if (!tonnes.gt(0) || !numeric(tonnes.toFixed())) return;
    lots.add(lot);
    // normalize() defaults some absent numeric keys to zero. Here they are unknown.
    const row = Object.fromEntries(fields.map((key) => [key, ""])) as Row;
    rows.push({ ...row, operator: lines[3], mass: tonnes.toFixed() });
  }
  if (!rows.length) return;
  return {
    rows,
    lots: [...lots],
    plant: lines[1],
    source: "Mill certificate · check lot weights and complete missing fields",
  };
}
