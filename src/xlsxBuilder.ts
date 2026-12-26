import { zipSync, strToU8 } from "fflate";
import D from "decimal.js";
import { check, type Row } from "./verifier";
import type { DeclarationFinanceSummary } from "./cbamFinance";

D.set({ precision: 70 });

function xmlEsc(s: string): string {
  return s
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Neutralize spreadsheet formula-triggering prefixes on untrusted string cells
 * (even when preceded by whitespace or control characters).
 */
export function safeSpreadsheetText(raw: string): string {
  const cleaned = String(raw ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
  if (/^[\s\t\r\n]*[=+\-@]/.test(cleaned)) {
    return "'" + cleaned;
  }
  return cleaned;
}

function colLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

type CellSpec =
  | { kind: "str"; value: string }
  | { kind: "num"; value: string | number }
  | { kind: "formula"; formula: string; cached: string | number };

function renderCell(rowIdx1: number, colIdx0: number, cell: CellSpec): string {
  const ref = `${colLetter(colIdx0)}${rowIdx1}`;
  if (cell.kind === "str") {
    return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(safeSpreadsheetText(cell.value))}</t></is></c>`;
  }
  if (cell.kind === "num") {
    const n = String(cell.value).trim();
    if (!n || !/^-?\d+(?:\.\d+)?$/.test(n)) {
      return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(safeSpreadsheetText(n))}</t></is></c>`;
    }
    return `<c r="${ref}" t="n"><v>${n}</v></c>`;
  }
  // Formula cell (trusted template only)
  const cached = String(cell.cached).trim();
  const isNumeric = /^-?\d+(?:\.\d+)?$/.test(cached);
  if (isNumeric) {
    return `<c r="${ref}"><f>${xmlEsc(cell.formula)}</f><v>${cached}</v></c>`;
  }
  return `<c r="${ref}" t="str"><f>${xmlEsc(cell.formula)}</f><v>${xmlEsc(cached)}</v></c>`;
}

function buildSheetXml(rows: CellSpec[][]): string {
  const rowXml = rows
    .map((cells, ri) => {
      const rNum = ri + 1;
      return `<row r="${rNum}">${cells.map((c, ci) => renderCell(rNum, ci, c)).join("")}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
}

const str = (value: string): CellSpec => ({ kind: "str", value });
const num = (value: string | number): CellSpec => ({ kind: "num", value });
const fml = (formula: string, cached: string | number): CellSpec => ({
  kind: "formula",
  formula,
  cached,
});

/**
 * Generates a 4-sheet, formula-live OOXML (.xlsx) CBAM Audit & Emissions Workbook.
 * Zero SheetJS dependency; strict formula-injection protection; Decimal-matched cached values.
 */
export function buildCbamWorkbookXlsx(
  rows: Row[],
  finance: DeclarationFinanceSummary,
): Uint8Array {
  const checks = rows.map(check);
  const first = rows[0];
  const lastGoodRow = rows.length + 1; // row 1 is header, data starts row 2

  // Sheet 2: Goods_Calculations (columns A..Z, with live linked financial formulas)
  const goodsHeader: CellSpec[] = [
    str("Row"),
    str("EORI"),
    str("Period"),
    str("CN Code"),
    str("Category"),
    str("Origin"),
    str("Net Quantity"),
    str("Unit"),
    str("Direct Emissions (tCO2e)"),
    str("Electricity (MWh)"),
    str("Grid Factor (tCO2e/MWh)"),
    str("Indirect Emissions (tCO2e)"),
    str("Precursor Emissions (tCO2e)"),
    str("Total Embedded Emissions (tCO2e)"),
    str("Calculated SEE"),
    str("Reported SEE"),
    str("SEE Variance"),
    str("Unverified Defaults (tCO2e)"),
    str("Default Share"),
    str("Annex II Scope"),
    str("SEFA Method"),
    str("Free Allocation Adj. (tCO2e)"),
    str("Confirmed Carbon Credit (EUR)"),
    str("Indicative Net Liability (EUR)"),
    str("Default vs Actual Delta (EUR)"),
    str("Server Verification Status (Immutable)"),
  ];

  let totalTonnes = new D(0);
  let totalMwh = new D(0);
  let totalDirect = new D(0);
  let totalIndirect = new D(0);
  let totalPrecursor = new D(0);
  let totalEmbedded = new D(0);

  const goodsRows: CellSpec[][] = [goodsHeader];
  rows.forEach((r, idx) => {
    const rNum = idx + 2;
    const chk = checks[idx];
    const fin = finance.rows[idx];
    const isElec = r.cn === "27160000";
    const unit = isElec ? "MWh" : "t";

    const massD = new D(r.mass || "0");
    if (isElec) totalMwh = totalMwh.plus(massD);
    else totalTonnes = totalTonnes.plus(massD);

    const directD = new D(r.direct || "0");
    const indirectD = new D(chk.indirect || "0");
    const precD = new D(r.precursorEmissions || "0");
    const totalD = new D(chk.total || "0");
    const calcSeeD = massD.gt(0) ? totalD.div(massD) : new D(0);
    const repSeeD = r.see ? new D(r.see) : null;
    const seeVarD = repSeeD ? calcSeeD.minus(repSeeD).abs() : new D(0);
    const defD = new D(r.defaultEmissions || "0");
    const defShareD = totalD.gt(0) ? defD.div(totalD) : new D(0);

    totalDirect = totalDirect.plus(directD);
    totalIndirect = totalIndirect.plus(indirectD);
    totalPrecursor = totalPrecursor.plus(precD);
    totalEmbedded = totalEmbedded.plus(totalD);

    goodsRows.push([
      num(idx + 1),
      str(r.eori),
      str(r.period),
      str(r.cn),
      str(chk.category ?? "Unknown"),
      str(r.origin),
      num(r.mass || "0"),
      str(unit),
      num(r.direct || "0"),
      num(r.electricity || "0"),
      num(r.gridFactor || "0"),
      // L = J * K (Electricity * GridFactor)
      fml(`J${rNum}*K${rNum}`, indirectD.toFixed()),
      num(r.precursorEmissions || "0"),
      // N = I + L + M (Direct + Indirect + Precursor)
      fml(`I${rNum}+L${rNum}+M${rNum}`, totalD.toFixed()),
      // O = IF(G>0, N/G, 0)
      fml(`IF(G${rNum}>0,N${rNum}/G${rNum},0)`, calcSeeD.toDecimalPlaces(9).toFixed()),
      r.see ? num(r.see) : str(""),
      // Q = IF(P="", 0, ABS(O-P))
      fml(`IF(P${rNum}="",0,ABS(O${rNum}-P${rNum}))`, seeVarD.toDecimalPlaces(9).toFixed()),
      num(r.defaultEmissions || "0"),
      // S = IF(N>0, R/N, 0)
      fml(`IF(N${rNum}>0,R${rNum}/N${rNum},0)`, defShareD.toDecimalPlaces(6).toFixed()),
      str(fin?.annexIIScope ?? "unknown"),
      str(fin?.sefaMethod ?? "incomplete"),
      fin?.freeAllocationAdjustment !== null && fin?.freeAllocationAdjustment !== undefined
        ? num(fin.freeAllocationAdjustment)
        : str("Incomplete inputs"),
      num(fin?.confirmedCarbonCreditEur ?? "0.00"),
      // X = MAX(0, (applicable - V)*Executive_Summary!$B$6 - W) respecting emissionsBasis FIRST (P1-09)
      fin?.indicativeNetLiabilityEur !== null && fin?.indicativeNetLiabilityEur !== undefined
        ? fml(
            fin.emissionsBasis === "official_default" && fin.defaultReference
              ? `MAX(0,(G${rNum}*${fin.defaultReference.applicableValue}-V${rNum})*Executive_Summary!$B$6-W${rNum})`
              : fin.annexIIScope === "direct_only" && precD.eq(0)
                ? `MAX(0,(I${rNum}-V${rNum})*Executive_Summary!$B$6-W${rNum})`
                : fin.annexIIScope === "direct_and_indirect"
                  ? `MAX(0,(N${rNum}-V${rNum})*Executive_Summary!$B$6-W${rNum})`
                  : `MAX(0,(${fin.applicableEmissions ?? "0"}-V${rNum})*Executive_Summary!$B$6-W${rNum})`,
            fin.indicativeNetLiabilityEur,
          )
        : str("Incomplete inputs"),
      fin?.defaultVsActualDeltaEur !== null && fin?.defaultVsActualDeltaEur !== undefined && fin.defaultScenarioNetLiabilityEur !== null
        ? fml(
            `${fin.defaultScenarioNetLiabilityEur}-X${rNum}`,
            fin.defaultVsActualDeltaEur,
          )
        : str("Incomplete inputs"),
      str(chk.errors.length === 0 ? "PASS (22/22)" : `REVIEW (${chk.errors.length} findings)`),
    ]);
  });

  // Sheet 1: Executive_Summary (formula-linked to Goods_Calculations)
  const summaryRows: CellSpec[][] = [
    [str("ClearCBAM Definitive-Phase Emissions & Cost Summary"), str("")],
    [str("Importer EORI"), str(first?.eori ?? "")],
    [str("Reporting Period"), str(first?.period ?? "")],
    [str("Regulatory Dataset Version"), str(finance.datasetVersion)],
    [str("SEFA Methodology"), str(finance.sefaRegulation)],
    [str("ETS Certificate Price (EUR/tCO2e)"), num(finance.etsPriceEur)],
    [str("Certificate Price Source"), str(finance.priceSource)],
    [str("Estimate Completeness Status"), str(finance.estimateStatus)],
    [str("Total Net Mass — Tonnes (t)"), fml(`SUMIF(Goods_Calculations!H2:H${lastGoodRow},"t",Goods_Calculations!G2:G${lastGoodRow})`, totalTonnes.toFixed())],
    [str("Total Electricity — MWh"), fml(`SUMIF(Goods_Calculations!H2:H${lastGoodRow},"MWh",Goods_Calculations!G2:G${lastGoodRow})`, totalMwh.toFixed())],
    [str("Total Direct Emissions (tCO2e)"), fml(`SUM(Goods_Calculations!I2:I${lastGoodRow})`, totalDirect.toFixed())],
    [str("Total Indirect Emissions (tCO2e)"), fml(`SUM(Goods_Calculations!L2:L${lastGoodRow})`, totalIndirect.toFixed())],
    [str("Total Precursor Emissions (tCO2e)"), fml(`SUM(Goods_Calculations!M2:M${lastGoodRow})`, totalPrecursor.toFixed())],
    [str("Total Gross Embedded Emissions (tCO2e)"), fml(`SUM(Goods_Calculations!N2:N${lastGoodRow})`, totalEmbedded.toFixed())],
    [
      str("Total Free Allocation Adjustment (tCO2e)"),
      finance.totalFreeAllocationAdjustment !== null
        ? num(finance.totalFreeAllocationAdjustment)
        : str("Incomplete inputs"),
    ],
    [str("Claimed Foreign Carbon Credit — Unverified (EUR)"), num(finance.totalClaimedCarbonCreditEur)],
    [str("Confirmed Eligible Carbon Credit (EUR)"), num(finance.totalConfirmedCarbonCreditEur)],
    [
      str("Total Indicative Net CBAM Liability (EUR)"),
      finance.totalIndicativeNetLiabilityEur !== null
        ? fml(`SUM(Goods_Calculations!X2:X${lastGoodRow})`, finance.totalIndicativeNetLiabilityEur)
        : str("Incomplete inputs"),
    ],
    [
      str("Total Default-Value Scenario Liability (EUR)"),
      finance.totalDefaultScenarioLiabilityEur !== null
        ? num(finance.totalDefaultScenarioLiabilityEur)
        : str("Incomplete inputs"),
    ],
    [
      str("Default vs. Actual Cost Delta (EUR)"),
      finance.totalDefaultVsActualDeltaEur !== null
        ? fml(`SUM(Goods_Calculations!Y2:Y${lastGoodRow})`, finance.totalDefaultVsActualDeltaEur)
        : str("Incomplete inputs"),
    ],
    [str("Art. 2a 50-Tonne Annual Threshold Status"), str(finance.threshold.status)],
    [str("Missing Inputs / Notes"), str(finance.missingInputs.join("; ") || "None")],
  ];

  // Sheet 3: Rule_Audit_Log
  const auditRows: CellSpec[][] = [
    [str("Row"), str("CN Code"), str("Rule ID"), str("Classification"), str("Status"), str("Message")],
  ];
  finance.rows.forEach((fin, idx) => {
    if (fin.classifiedFindings.length === 0) {
      auditRows.push([
        num(idx + 1),
        str(fin.cn),
        str("ALL-22"),
        str("application_validation"),
        str("PASS"),
        str("All 22 ClearCBAM checks passed."),
      ]);
    } else {
      for (const f of fin.classifiedFindings) {
        auditRows.push([
          num(idx + 1),
          str(fin.cn),
          str(f.id),
          str(f.classification),
          str("FLAGGED"),
          str(f.message),
        ]);
      }
    }
  });

  // Sheet 4: Supplier_Data_Gaps
  const gapRows: CellSpec[][] = [
    [str("Row"), str("Operator"), str("Installation ID"), str("CN Code"), str("Gap Type"), str("Action Required")],
  ];
  rows.forEach((r, idx) => {
    const fin = finance.rows[idx];
    if (!fin) return;
    for (const missing of fin.missingInputs) {
      gapRows.push([
        num(idx + 1),
        str(r.operator || "(missing)"),
        str(r.installation || "(missing)"),
        str(r.cn),
        str("missing_regulatory_input"),
        str(missing),
      ]);
    }
    if (fin.carbonCreditStatus === "reported_unverified") {
      gapRows.push([
        num(idx + 1),
        str(r.operator || "(missing)"),
        str(r.installation || "(missing)"),
        str(r.cn),
        str("unverified_carbon_price"),
        str("Obtain accredited verification and net-of-rebate payment confirmation under Art. 9."),
      ]);
    }
    for (const f of fin.classifiedFindings) {
      if (f.classification === "evidence_gap" || f.classification === "review_warning") {
        gapRows.push([
          num(idx + 1),
          str(r.operator || "(missing)"),
          str(r.installation || "(missing)"),
          str(r.cn),
          str(f.classification),
          str(`${f.id}: ${f.message}`),
        ]);
      }
    }
  });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Executive_Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Goods_Calculations" sheetId="2" r:id="rId2"/>
    <sheet name="Rule_Audit_Log" sheetId="3" r:id="rId3"/>
    <sheet name="Supplier_Data_Gaps" sheetId="4" r:id="rId4"/>
  </sheets>
</workbook>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
</Relationships>`;

  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rootRels),
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(wbRels),
    "xl/worksheets/sheet1.xml": strToU8(buildSheetXml(summaryRows)),
    "xl/worksheets/sheet2.xml": strToU8(buildSheetXml(goodsRows)),
    "xl/worksheets/sheet3.xml": strToU8(buildSheetXml(auditRows)),
    "xl/worksheets/sheet4.xml": strToU8(buildSheetXml(gapRows)),
  });
}
