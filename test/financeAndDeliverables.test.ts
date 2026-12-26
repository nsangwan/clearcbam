import { describe, expect, it } from "vitest";
import { exports } from "cloudflare:workers";
import D from "decimal.js";
import { unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import { sample, type Row } from "../src/verifier";
import {
  annexIIScope,
  getDefaultMarkupRate,
  lookupDefaultReference,
} from "../src/cbamReference";
import {
  assessAnnualThreshold,
  calculateDeclarationFinance,
  calculateRowFinance,
  type FinanceInputs,
  type RowMetadata,
} from "../src/cbamFinance";
import { buildCbamWorkbookXlsx, safeSpreadsheetText } from "../src/xlsxBuilder";
import {
  buildManagementMemoHtml,
  buildSupplierChasePack,
} from "../src/deliverables";
import { isEligibleFreeSample } from "../src/exportBundle";

const baseInputs: FinanceInputs = {
  etsPriceEur: "75",
  priceSource: "user_planning_scenario",
};

describe("Pillar 1 & 3: Statutory 2026 CBAM Finance Engine & Deliverables", () => {
  it("uses published CN-level Regulation 2025/2620 benchmarks and official EC published default values (IN/CN/TR/fallback)", () => {
    const steelC = lookupDefaultReference("73181588", "IN", 2026, "BF-BOF");
    expect(steelC?.processBenchmarkA).toBe("0.038");
    expect(steelC?.defaultBenchmarkB).toBe("1.364");
    expect(steelC?.defaultSource).toBe("country_specific");
    expect(steelC?.baseValue).toBe("5.72");

    const steelCN = lookupDefaultReference("73181588", "CN", 2026, "BF-BOF");
    expect(steelCN?.baseValue).toBe("6.375");

    const steelTR = lookupDefaultReference("73181588", "TR", 2026, "BF-BOF");
    expect(steelTR?.defaultSource).toBe("country_specific");
    expect(steelTR?.baseValue).toBe("5.43");
    expect(steelTR?.applicableValue).not.toBe(steelC?.applicableValue);

    const steelFallback = lookupDefaultReference("73181588", "ZA", 2026, "BF-BOF");
    expect(steelFallback?.defaultSource).toBe("global_fallback");
    expect(steelFallback?.origin).toBe("GLOBAL_FALLBACK");

    const steelD = lookupDefaultReference("73181588", "IN", 2026, "DRI-EAF");
    expect(steelD?.defaultBenchmarkB).toBe("0.475");
    const steelE = lookupDefaultReference("73181588", "IN", 2026, "EAF");
    expect(steelE?.defaultBenchmarkB).toBe("0.066");

    const hydro = lookupDefaultReference("28041000", "CN", 2026);
    expect(hydro?.processBenchmarkA).toBe("5.089");
    expect(hydro?.defaultBenchmarkB).toBe("5.089");

    // Unsupported CN fails closed (null) instead of fabricating official benchmarks
    expect(lookupDefaultReference("72021120", "IN", 2026)).toBeNull();
  });

  it("classifies CN 26011200 (agglomerated iron ore) and CN 28342100 (potassium nitrate) as direct_and_indirect with nonzero indirect emissions", () => {
    expect(annexIIScope("26011200")).toBe("direct_and_indirect");
    expect(annexIIScope("28342100")).toBe("direct_and_indirect");
    expect(annexIIScope("73181588")).toBe("direct_only");
    expect(annexIIScope("27160000")).toBe("electricity_mwh");

    const oreRow: Row = {
      ...sample,
      cn: "26011200",
      mass: "100",
      direct: "20",
      electricity: "40",
      gridFactor: "0.5",
      precursorMass: "0",
      precursorEmissions: "0",
      defaultEmissions: "0",
      see: "",
    };
    const oreFin = calculateRowFinance(oreRow, { rowId: "ore-1" }, baseInputs);
    expect(oreFin.applicableEmissions).toBe("40");

    const kno3Row: Row = {
      ...oreRow,
      cn: "28342100",
      direct: "100",
      electricity: "60",
      gridFactor: "0.5",
    };
    const kno3Fin = calculateRowFinance(kno3Row, { rowId: "kno3-1" }, baseInputs);
    expect(kno3Fin.applicableEmissions).toBe("130");
  });

  it("computes Equation 4 Column A SEFA without double-adjusting precursorSefa, keeps official_default primary consistent with default scenario, and assigns 0 FA to electricity", () => {
    const complexRow: Row = {
      ...sample,
      cn: "73181588",
      mass: "100",
      direct: "120",
      electricity: "40",
      gridFactor: "0.5",
      precursorMass: "80",
      precursorEmissions: "40",
      defaultEmissions: "10",
    };

    // 1. Fail closed when Column A complex good lacks precursorDirectEmissions & precursorSefa
    const incomplete = calculateRowFinance(
      complexRow,
      { rowId: "c1", emissionsBasis: "verified_actual" },
      baseInputs,
    );
    expect(incomplete.estimateStatus).toBe("incomplete_inputs");
    expect(incomplete.freeAllocationAdjustment).toBeNull();
    expect(incomplete.applicableEmissions).toBeNull();

    // 2. Column A Equation 4: mass * (processBenchmarkA * cbamFactor + weightedPrecursorSefa)
    // = 100 * (0.038 * 0.975 + 1.05) = 100 * (0.03705 + 1.05) = 108.705
    const colA = calculateRowFinance(
      complexRow,
      {
        rowId: "c1",
        emissionsBasis: "verified_actual",
        productionRoute: "BF-BOF",
        precursorDirectEmissions: "30",
        precursorSefa: "1.05",
      },
      baseInputs,
    );
    expect(colA.sefaMethod).toBe("column_a_actual");
    expect(colA.applicableEmissions).toBe("150");
    expect(colA.freeAllocationAdjustment).toBe("108.705");
    expect(colA.remainingCertificates).toBe("41.295");

    // 3. Official default basis: applicableEmissions = mass * defaultRef.applicableValue AND Column B (no precursorSefa!)
    const colB = calculateRowFinance(
      complexRow,
      {
        rowId: "c1",
        emissionsBasis: "official_default",
        productionRoute: "BF-BOF",
        precursorSefa: "1.05",
      },
      baseInputs,
    );
    expect(colB.sefaMethod).toBe("column_b_default");
    expect(colB.applicableEmissions).toBe(colB.defaultScenarioEmissions);
    // defaultBenchmarkB (1.364) * 100 * 0.975 = 132.99
    expect(colB.freeAllocationAdjustment).toBe("132.99");
    // Invariant: official_default primary liability MUST equal default scenario liability!
    expect(colB.indicativeNetLiabilityEur).toBe(colB.defaultScenarioNetLiabilityEur);
    expect(colB.defaultVsActualDeltaEur).toBe("0.00");

    // 4. Electricity gets explicit 0 free allocation
    const elecRow: Row = {
      ...sample,
      cn: "27160000",
      mass: "100",
      direct: "0",
      electricity: "100",
      gridFactor: "0.45",
      precursorMass: "0",
      precursorEmissions: "0",
      defaultEmissions: "0",
      see: "",
    };
    const elecFin = calculateRowFinance(elecRow, { rowId: "e1" }, baseInputs);
    expect(elecFin.sefaMethod).toBe("electricity_zero");
    expect(elecFin.freeAllocationAdjustment).toBe("0");
    expect(elecFin.applicableEmissions).toBe("45");
  });

  it("preserves high-precision Decimal products and fails closed when obligatory emissions inputs are missing", () => {
    const highPrecRow: Row = {
      ...sample,
      cn: "26011200",
      mass: "100",
      direct: "200",
      electricity: "1.000000001",
      gridFactor: "0.123456789",
      precursorMass: "0",
      precursorEmissions: "0",
      defaultEmissions: "0",
      see: "",
    };
    const hpFin = calculateRowFinance(highPrecRow, { rowId: "hp" }, baseInputs);
    // 200 + 0.123456789123456789 = 200.123457 (not truncated to 200!)
    expect(hpFin.applicableEmissions).toBe("200.123457");

    const missingDirectRow: Row = {
      ...sample,
      cn: "72061000",
      direct: "",
      electricity: "",
      gridFactor: "",
      precursorMass: "0",
      precursorEmissions: "0",
      defaultEmissions: "0",
      see: "",
    };
    const missingFin = calculateRowFinance(
      missingDirectRow,
      { rowId: "m1" },
      baseInputs,
    );
    expect(missingFin.estimateStatus).toBe("incomplete_inputs");
    expect(missingFin.applicableEmissions).toBeNull();

    // Missing precursorEmissions when precursorMass > 0 MUST fail closed (P1-01)
    const missingPrecRow: Row = {
      ...sample,
      cn: "73181588",
      precursorMass: "80",
      precursorEmissions: "",
    };
    const missingPrecFin = calculateRowFinance(
      missingPrecRow,
      { rowId: "mp1", emissionsBasis: "verified_actual", precursorSefa: "0.3" },
      baseInputs,
    );
    expect(missingPrecFin.estimateStatus).toBe("incomplete_inputs");
    expect(missingPrecFin.indicativeNetLiabilityEur).toBeNull();
  });

  it("applies 1% fertiliser markup (2026-2028) vs 10%/20%/30% other goods and supports negative defaultVsActualDeltaEur", () => {
    expect(getDefaultMarkupRate("31021012", 2026)).toBe("0.01");
    expect(getDefaultMarkupRate("31021012", 2028)).toBe("0.01");
    expect(getDefaultMarkupRate("28342100", 2028)).toBe("0.01");
    expect(getDefaultMarkupRate("73181588", 2026)).toBe("0.10");
    expect(getDefaultMarkupRate("73181588", 2027)).toBe("0.20");
    expect(getDefaultMarkupRate("73181588", 2028)).toBe("0.30");

    const dirtyMill: Row = {
      ...sample,
      cn: "72061000",
      mass: "100",
      direct: "450",
      electricity: "0",
      gridFactor: "0",
      precursorMass: "0",
      precursorEmissions: "0",
      defaultEmissions: "0",
      see: "",
    };
    const fin = calculateRowFinance(
      dirtyMill,
      { rowId: "d1", emissionsBasis: "verified_actual", productionRoute: "BF-BOF" },
      baseInputs,
    );
    expect(Number(fin.defaultVsActualDeltaEur)).toBeLessThan(0);
  });

  it("enforces full amended Art. 9(1)-(4) carbon price credit matrix", () => {
    const simpleSteel: Row = {
      ...sample,
      cn: "72061000",
      mass: "100",
      direct: "200",
      electricity: "0",
      gridFactor: "0",
      precursorMass: "0",
      precursorEmissions: "0",
      defaultEmissions: "0",
      carbonPaid: "1000",
      proof: "RECEIPT-42",
      see: "",
    };

    // Planning assumption must NEVER receive a confirmed credit
    const planning = calculateRowFinance(
      simpleSteel,
      {
        rowId: "p1",
        emissionsBasis: "planning_assumption",
        carbonPriceVerified: true,
      },
      baseInputs,
    );
    expect(planning.carbonCreditStatus).toBe("ineligible_basis");
    expect(planning.confirmedCarbonCreditEur).toBe("0.00");

    // Supplier unverified -> claimed, NOT deducted
    const unverified = calculateRowFinance(
      simpleSteel,
      { rowId: "u1", emissionsBasis: "supplier_unverified" },
      baseInputs,
    );
    expect(unverified.carbonCreditStatus).toBe("reported_unverified");
    expect(unverified.claimedCarbonCreditEur).toBe("1000.00");
    expect(unverified.confirmedCarbonCreditEur).toBe("0.00");

    // Verified actual with FX rate & rebate -> deducted ONLY on actuals, NEVER on default scenario
    const verified = calculateRowFinance(
      simpleSteel,
      {
        rowId: "v1",
        emissionsBasis: "verified_actual",
        carbonPriceVerified: true,
        carbonPriceCurrency: "USD",
        carbonPriceFxRate: "0.9",
        carbonPriceRebateEur: "100",
      },
      baseInputs,
    );
    expect(verified.carbonCreditStatus).toBe("verified_eligible");
    expect(verified.confirmedCarbonCreditEur).toBe("800.00"); // 1000 * 0.9 - 100
    expect(verified.defaultScenarioNetLiabilityEur).toBe(
      unverified.defaultScenarioNetLiabilityEur,
    );

    // Default basis with Art. 9(4) yearly default carbon price works even when actual carbonPaid is 0
    const defWithYearlyCp = calculateRowFinance(
      { ...simpleSteel, carbonPaid: "0", proof: "" },
      {
        rowId: "dcp1",
        emissionsBasis: "official_default",
        defaultCarbonPricePerTonneEur: "10",
      },
      baseInputs,
    );
    expect(defWithYearlyCp.carbonCreditStatus).toBe("verified_eligible");
    expect(Number(defWithYearlyCp.confirmedCarbonCreditEur)).toBeGreaterThan(0);
    expect(defWithYearlyCp.indicativeNetLiabilityEur).toBe(
      defWithYearlyCp.defaultScenarioNetLiabilityEur,
    );
  });

  it("assesses Art. 2a 50-tonne cumulative threshold accurately for incomplete years and boundaries", () => {
    const row30 = { ...sample, mass: "30" };
    // 30 + 10 = 40 with fullYearComplete = false MUST remain unknown_incomplete_year!
    expect(assessAnnualThreshold([row30], "10", false).status).toBe(
      "unknown_incomplete_year",
    );
    // 30 + 21 = 51 with fullYearComplete = false IS immediately above_threshold!
    expect(assessAnnualThreshold([row30], "21", false).status).toBe(
      "above_threshold",
    );
    expect(assessAnnualThreshold([row30], "20", true).status).toBe(
      "at_or_below_threshold",
    );
    expect(assessAnnualThreshold([row30], "20.0001", true).status).toBe(
      "above_threshold",
    );
  });

  it("builds formula-live .xlsx workbook with linked financial formulas and verifies recalculation parity", () => {
    const rows: Row[] = [
      {
        ...sample,
        operator: "  =CMD|' /C calc'!A0",
        cn: "72061000",
        mass: "100",
        direct: "200",
        electricity: "40",
        gridFactor: "0.5",
        precursorMass: "0",
        precursorEmissions: "0",
        defaultEmissions: "0",
        see: "2.2",
      },
    ];
    const meta: RowMetadata[] = [
      { rowId: "r1", emissionsBasis: "verified_actual", productionRoute: "BF-BOF" },
    ];
    const fin = calculateDeclarationFinance(rows, meta, baseInputs);
    const xlsx = buildCbamWorkbookXlsx(rows, fin);
    const unzipped = unzipSync(xlsx);
    expect(safeSpreadsheetText("  =SUM(A1)")).toBe("'  =SUM(A1)");

    const sheet2Text = new TextDecoder().decode(unzipped["xl/worksheets/sheet2.xml"]);
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      parseTagValue: false,
    });
    const s2 = parser.parse(sheet2Text);
    const dataRow = s2.worksheet.sheetData.row[1].c;
    const byRef = new Map<string, { f?: string; v?: string }>(
      dataRow.map((c: Record<string, string>) => [c["@_r"], c]),
    );

    // Verify linked financial formula X2 = MAX(0,(I2-V2)*Executive_Summary!$B$6-W2)
    expect(byRef.get("X2")!.f).toBe("MAX(0,(I2-V2)*Executive_Summary!$B$6-W2)");
    const I2 = new D(byRef.get("I2")!.v!); // 200
    const V2 = new D(byRef.get("V2")!.v!); // 129.48 (1.328 * 100 * 0.975)
    const W2 = new D(byRef.get("W2")!.v!); // 0
    const B6 = new D("75");
    const evalX2 = D.max(0, I2.minus(V2).times(B6).minus(W2));
    expect(evalX2.toFixed(2)).toBe(String(byRef.get("X2")!.v));

    // Simulate editing I2 from 200 -> 250 and confirm formula recalculates identically to server engine
    const editedFin = calculateRowFinance(
      { ...rows[0], direct: "250", see: "" },
      meta[0],
      baseInputs,
    );
    const recalcX2 = D.max(0, new D("250").minus(V2).times(B6).minus(W2));
    expect(recalcX2.toFixed(2)).toBe(editedFin.indicativeNetLiabilityEur);

    // Official-default row workbook formula must reference G2*applicableValue, NOT I2 (P1-09)
    const defRow: Row = {
      ...sample,
      cn: "73181588",
      origin: "IN",
      mass: "100",
      direct: "120",
      precursorMass: "0",
      precursorEmissions: "0",
      defaultEmissions: "0",
      see: "",
    };
    const defMeta: RowMetadata[] = [{ rowId: "d-1", emissionsBasis: "official_default" }];
    const defFin = calculateDeclarationFinance([defRow], defMeta, baseInputs);
    const defXlsx = buildCbamWorkbookXlsx([defRow], defFin);
    const defS2 = parser.parse(
      new TextDecoder().decode(unzipSync(defXlsx)["xl/worksheets/sheet2.xml"]),
    );
    const defByRef = new Map<string, { f?: string; v?: string }>(
      defS2.worksheet.sheetData.row[1].c.map((c: Record<string, string>) => [c["@_r"], c]),
    );
    expect(defByRef.get("X2")!.f).toBe("MAX(0,(G2*6.292-V2)*Executive_Summary!$B$6-W2)");
    const defRecalc = D.max(
      0,
      new D("100").times("6.292").minus(defByRef.get("V2")!.v!).times("75"),
    );
    expect(defRecalc.toFixed(2)).toBe(defByRef.get("X2")!.v);

    const memoHtml = buildManagementMemoHtml(rows, fin, "abc123");
    expect(memoHtml).not.toContain("<script>");
    expect(memoHtml).toContain("ClearCBAM XML draft");

    const chase = buildSupplierChasePack(rows, fin);
    expect(chase).toContain("[INSERT SINGLE-USE SUPPLIER PORTAL LINK FROM CLEARCBAM]");
    expect(chase).not.toContain("/supplier/");
  });

  it("disqualifies free sample export when custom metadata is added and prevents paid artifact leakage on /api/verify", async () => {
    expect(isEligibleFreeSample([sample])).toBe(true);
    expect(
      isEligibleFreeSample([sample], [{ rowId: "r1", productionRoute: "EAF" }]),
    ).toBe(false);

    const verifyRes = await exports.default.fetch("https://unit.test/api/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows: [sample], metadata: [{ rowId: "r1" }] }),
    });
    expect(verifyRes.status).toBe(200);
    const vJson = await verifyRes.json<Record<string, unknown>>();
    expect(vJson.finance).toBeTruthy();
    expect(vJson.xml).toBeUndefined();
    expect(vJson.xlsxBase64).toBeUndefined();
    expect(vJson.memoHtml).toBeUndefined();
  });
});
