import { describe, expect, it } from "vitest";
import { exports } from "cloudflare:workers";
import { zipSync, strToU8 } from "fflate";
import {
  extractEmbeddedPdfText,
  ingestCsvOrText,
  ingestXlsx,
  normalizeCnOrTaric,
  parseLocaleNumber,
  resolveCountryIso2,
} from "../src/intake";
import { parseXlsxSelective } from "../src/xlsxIntake";

function buildSyntheticXlsx(
  sheets: { name: string; xml: string }[],
  extraEntries: Record<string, Uint8Array> = {},
): Uint8Array {
  const wbSheets = sheets
    .map(
      (s, i) =>
        `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    )
    .join("");
  const rels = sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join("");
  const files: Record<string, Uint8Array> = {
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${wbSheets}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    ),
    ...extraEntries,
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(s.xml);
  });
  return zipSync(files);
}

describe("Pillar 1: Messy real-world customs & CBAM intake", () => {
  it("parses semicolon EU CSV with BOM, comma decimals, kg/lbs conversion, 10-digit TARIC, country names, and 4-bucket triage", () => {
    const csv = [
      "\uFEFFImporter EORI;Reporting Period;Country of Origin;TARIC Code;Installation ID;Operator;Net Mass (kg);Direct Emissions;Electricity MWh;Grid Factor;Production Route",
      "NL123456789;2026-Q4;India;7318 15 88 90;IN-PN-042;Deccan Fasteners;100.000,50;120,5;40;0,5;BF-BOF",
      "NL123456789;2026-Q4;Türkiye;7604210000;TR-IZ-015;Izmir Profiles;50000 kg;65;20;0,45;Primary smelting",
      "NL123456789;2026-Q4;Germany;73181588;DE-01;Ruhr Works;10000;12;5;0,4;EAF",
      "NL123456789;2026-Q4;China;39269097;CN-PL-01;Plastics Co;25000;10;2;0,5;",
      "NL123456789;2026-Q4;India;7318;IN-BAD;Incomplete HS;10000;10;2;0,5;",
    ].join("\n");

    const report = ingestCsvOrText(csv, "atlas-export.csv", "auto");
    expect(report.detectedDelimiter).toBe(";");
    expect(report.detectedLocale).toBe("eu");
    expect(report.counts).toEqual({
      inScope: 2,
      exempt: 1,
      outOfScope: 1,
      needsReview: 1,
    });
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].rows[0].cn).toBe("73181588");
    expect(report.groups[0].rows[0].origin).toBe("IN");
    expect(report.groups[0].rows[0].mass).toBe("100.0005");
    expect(report.groups[0].rows[0].direct).toBe("120.5");
    expect(report.groups[0].metadata[0].originalCode).toBe("7318 15 88 90");
    expect(report.groups[0].metadata[0].productionRoute).toBe("BF-BOF");
    expect(report.groups[0].rows[1].origin).toBe("TR");
    expect(report.groups[0].rows[1].mass).toBe("50");
  });

  it("quarantines ambiguous locale separators, malformed grouping, and conflicting units", () => {
    expect(parseLocaleNumber("1,250", "auto").kind).toBe("ambiguous");
    expect(parseLocaleNumber("1,250", "eu")).toEqual({ kind: "ok", value: "1.250" });
    expect(parseLocaleNumber("1,250", "en")).toEqual({ kind: "ok", value: "1250" });
    expect(parseLocaleNumber("1.23.456", "auto").kind).toBe("invalid");
    expect(parseLocaleNumber("1,2,3", "auto").kind).toBe("invalid");
    expect(parseLocaleNumber("1\u202F250,50", "auto")).toEqual({
      kind: "ok",
      value: "1250.50",
    });

    const csv = [
      "eori,period,origin,cn,installation,operator,Net Mass (kg),direct,electricity,gridFactor",
      "NL123456789,2026-Q4,IN,73181588,IN-1,Mill A,50 t,60,10,0.5",
    ].join("\n");
    const report = ingestCsvOrText(csv, "conflict.csv", "en");
    expect(report.counts.needsReview).toBe(1);
    expect(report.items[0].reasons[0]).toContain("Conflicting units");
  });

  it("groups mixed EORI, period, and MWh vs tonnes into separate drafts without overwriting", () => {
    const csv = [
      "eori,period,origin,cn,installation,operator,mass,direct,electricity,gridFactor",
      "NL123456789,2026-Q1,IN,73181588,IN-1,Mill A,100,120,40,0.5",
      "DE987654321,2026-Q2,TR,76042100,TR-1,Mill B,50,65,20,0.5",
      "NL123456789,2026-Q1,UA,27160000,UA-G1,Grid Co,200,0,200,0.45",
    ].join("\n");
    const report = ingestCsvOrText(csv, "mixed.csv", "en");
    expect(report.counts.inScope).toBe(3);
    expect(report.groups).toHaveLength(3);
    expect(report.reconciliation.inScopeTonnes).toBe("150");
    expect(report.reconciliation.inScopeElectricityMwh).toBe("200");
  });

  it("selectively parses EC definitive V1.0-structured .xlsx, flags stale formula caches, and rejects unsafe files", () => {
    const instXml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Name of the installation</t></is></c><c r="B1" t="inlineStr"><is><t>Gujarat Steel Works</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Installation ID</t></is></c><c r="B2" t="inlineStr"><is><t>IN-GJ-900</t></is></c></row>
      <row r="3"><c r="A3" t="inlineStr"><is><t>Country</t></is></c><c r="B3" t="inlineStr"><is><t>India</t></is></c></row>
    </sheetData></worksheet>`;
    const goodsXml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1">
        <c r="A1" t="inlineStr"><is><t>EORI</t></is></c>
        <c r="B1" t="inlineStr"><is><t>Period</t></is></c>
        <c r="C1" t="inlineStr"><is><t>CN Code</t></is></c>
        <c r="D1" t="inlineStr"><is><t>Net Mass (t)</t></is></c>
        <c r="E1" t="inlineStr"><is><t>Direct Emissions</t></is></c>
        <c r="F1" t="inlineStr"><is><t>Electricity MWh</t></is></c>
        <c r="G1" t="inlineStr"><is><t>Grid Factor</t></is></c>
      </row>
      <row r="2">
        <c r="A2" t="inlineStr"><is><t>NL123456789</t></is></c>
        <c r="B2" t="inlineStr"><is><t>2026-Q4</t></is></c>
        <c r="C2" t="inlineStr"><is><t>73181588</t></is></c>
        <c r="D2" t="n"><v>80</v></c>
        <c r="E2"><f>SUM(Z1:Z5)</f><v>#REF!</v></c>
        <c r="F2" t="n"><v>30</v></c>
        <c r="G2" t="n"><v>0.5</v></c>
      </row>
    </sheetData></worksheet>`;
    const dummyRefXml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Unused ref table</t></is></c></row></sheetData></worksheet>`;

    const xlsx = buildSyntheticXlsx([
      { name: "A_InstData", xml: instXml },
      { name: "Summary_4_goods", xml: goodsXml },
      { name: "DefaultValuesSEE", xml: dummyRefXml },
    ]);

    const parsed = parseXlsxSelective(xlsx);
    expect(parsed.adapter).toBe("ec-definitive-v1");
    expect(parsed.extractedSheets.map((s) => s.name)).toEqual([
      "A_InstData",
      "Summary_4_goods",
    ]);

    const report = ingestXlsx(xlsx, "ec-definitive-v1.xlsx");
    expect(report.sourceFormat).toBe("xlsx-ec-definitive-v1");
    expect(report.counts.inScope).toBe(1);
    expect(report.groups[0].rows[0].operator).toBe("Gujarat Steel Works");
    expect(report.groups[0].rows[0].origin).toBe("IN");
    expect(report.groups[0].rows[0].mass).toBe("80");
    // Stale #REF! formula must NOT be coerced to 0!
    expect(report.groups[0].rows[0].direct).toBe("");
    expect(report.warnings.some((w) => w.includes("#REF!"))).toBe(true);

    // Reject macro-enabled workbook
    const xlsm = buildSyntheticXlsx(
      [{ name: "Sheet1", xml: goodsXml }],
      { "xl/vbaProject.bin": strToU8("VBA") },
    );
    expect(() => parseXlsxSelective(xlsm)).toThrow(/Macro-enabled/i);

    // Reject encrypted workbook
    const encrypted = buildSyntheticXlsx(
      [{ name: "Sheet1", xml: goodsXml }],
      { EncryptionInfo: strToU8("ENC") },
    );
    expect(() => parseXlsxSelective(encrypted)).toThrow(/encrypted/i);

    // Reject legacy OLE2 .xls
    expect(() =>
      parseXlsxSelective(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x00])),
    ).toThrow(/Legacy binary \.xls/i);
  });

  it("validates CN/TARIC normalization, country resolution, and PDF guards", () => {
    expect(normalizeCnOrTaric("7318 15 88 90")).toMatchObject({
      status: "ok",
      cn: "73181588",
    });
    expect(normalizeCnOrTaric("7.31815E+07").status).toBe("invalid");
    expect(normalizeCnOrTaric("731815").status).toBe("invalid");
    expect(resolveCountryIso2("Türkiye")).toBe("TR");
    expect(resolveCountryIso2("United Kingdom")).toBe("GB");

    expect(() =>
      extractEmbeddedPdfText(strToU8("%PDF-1.4\n/Encrypt 1 0 R\n")),
    ).toThrow(/encrypted/i);
    expect(() =>
      extractEmbeddedPdfText(strToU8("%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n")),
    ).toThrow(/No embedded text/i);
  });

  it("handles multipart upload on /api/intake", async () => {
    const csv =
      "eori;period;origin;cn;installation;operator;Net Mass (kg);direct;electricity;gridFactor\n" +
      "NL123456789;2026-Q4;India;73181588;IN-1;Deccan;100000;120;40;0,5";
    const fd = new FormData();
    fd.append("file", new File([csv], "customs.csv", { type: "text/csv" }));
    const res = await exports.default.fetch("https://unit.test/api/intake", {
      method: "POST",
      body: fd,
    });
    expect(res.status).toBe(200);
    const body = await res.json<{ report: ReturnType<typeof ingestCsvOrText> }>();
    expect(body.report.counts.inScope).toBe(1);
    expect(body.report.groups[0].rows[0].mass).toBe("100");
  });

  it("partitions >100-row groups into <=100-row chunks and warns explicitly on >500-row overflow", () => {
    const header = "eori,period,origin,cn,installation,operator,mass,direct,electricity,gridFactor";
    const row = "NL123456789,2026-Q4,IN,73181588,IN-1,Deccan,10,12,4,0.5";

    const csv101 = [header, ...Array(101).fill(row)].join("\n");
    const r101 = ingestCsvOrText(csv101, "101.csv", "en");
    expect(r101.counts.inScope).toBe(101);
    expect(r101.groups).toHaveLength(2);
    expect(r101.groups[0].rows).toHaveLength(100);
    expect(r101.groups[1].rows).toHaveLength(1);
    expect(r101.warnings.some((w) => w.includes("partitioned"))).toBe(true);

    const csv501 = [header, ...Array(501).fill(row)].join("\n");
    const r501 = ingestCsvOrText(csv501, "501.csv", "en");
    expect(r501.totalRowsDetected).toBe(500);
    expect(r501.warnings.some((w) => w.includes("exceeded 500"))).toBe(true);
  });

  it("round-trips an exported sample ClearCBAM XML draft via /api/extract", async () => {
    const expRes = await exports.default.fetch("https://unit.test/api/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([
        {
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
        },
      ]),
    });
    expect(expRes.status).toBe(200);
    const { xml } = await expRes.json<{ xml: string }>();
    const reimport = await exports.default.fetch("https://unit.test/api/extract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: xml, ai: false }),
    });
    expect(reimport.status).toBe(200);
    const parsed = await reimport.json<{ rows: unknown[] }>();
    expect(parsed.rows).toHaveLength(1);
  });
});

it("unwraps declaration rows, skips blank records and preserves unknown evidence", () => {
  const row = { "Net Mass (t)": "12", "CN code": "73181588", fuel: "", precursorEmissions: "bad" };
  const report = ingestCsvOrText(JSON.stringify({ rows: [{}, row], metadata: [] }));
  expect(report.items).toHaveLength(1);
  expect(report.items[0].row).toMatchObject({
    mass: "12", cn: "73181588", fuel: "", precursorEmissions: "", direct: "", eori: "",
  });
  for (const data of [{ rows: [] }, { rows: row }, { shipments: [row] }])
    expect(() => ingestCsvOrText(JSON.stringify(data))).toThrow();
});
