import D from "decimal.js";
import { category, check, type Row } from "./verifier";
import {
  annexIIScope,
  classifyRule,
  DATASET_VERSION,
  getCbamFactor,
  isExemptFrom50tThreshold,
  lookupDefaultReference,
  SEFA_REGULATION,
  type AnnexIIScope,
  type DefaultReference,
  type RuleClassification,
} from "./cbamReference";

D.set({ precision: 70 });

const EU_AND_EXEMPT = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR",
  "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK",
  "SI", "ES", "SE", "NO", "CH", "LI", "IS",
]);

export type EmissionsBasis =
  | "verified_actual"
  | "supplier_unverified"
  | "official_default"
  | "planning_assumption"
  | "unknown";

export type PriceSource = "user_planning_scenario" | "ec_quarterly_published";

export type RowMetadata = {
  rowId: string;
  originalCode?: string;
  productionRoute?: string;
  emissionsBasis?: EmissionsBasis;
  precursorDirectEmissions?: string;
  precursorIndirectEmissions?: string;
  /**
   * Mass-weighted specific embedded free allocation from relevant precursors
   * (tCO2e per tonne of final good), already adjusted for each precursor's own
   * reporting period under Implementing Reg. (EU) 2025/2620 Equation 4.
   */
  precursorSefa?: string;
  /** True only when foreign carbon price has accredited verification & net-of-rebate basis */
  carbonPriceVerified?: boolean;
  carbonPriceCurrency?: string;
  carbonPriceFxRate?: string;
  carbonPriceRebateEur?: string;
  /** Published yearly default carbon price per tCO2e for Art. 9(4) default-based deductions */
  defaultCarbonPricePerTonneEur?: string;
  sourceProvenance?: {
    file?: string;
    sheet?: string;
    rowNumber?: number;
    unitConversions?: string[];
  };
};

export type FinanceInputs = {
  etsPriceEur: string;
  priceSource: PriceSource;
  effectiveQuarter?: string;
  correctionFactor?: string;
  ytdCoveredTonnes?: string;
  fullYearComplete?: boolean;
};

export type DeclarationV2 = {
  schemaVersion: 2;
  declarationId: string;
  revision: number;
  rows: Row[];
  metadata: RowMetadata[];
  financeInputs: FinanceInputs;
  updatedAt: string;
};

export type ClassifiedFinding = {
  id: string;
  message: string;
  classification: RuleClassification;
};

export type RowFinanceResult = {
  rowId: string;
  cn: string;
  category: string | null;
  annexIIScope: AnnexIIScope | null;
  reportingYear: number | null;
  emissionsBasis: EmissionsBasis;
  estimateStatus: "indicative_scenario" | "incomplete_inputs";
  missingInputs: string[];
  grossReportedEmissions: string;
  applicableEmissions: string | null;
  applicableEmissionsBounds: { lower: string; upper: string } | null;
  sefaMethod: "column_a_actual" | "column_b_default" | "electricity_zero" | "incomplete";
  cbamFactor: string | null;
  freeAllocationAdjustment: string | null;
  remainingCertificates: string | null;
  grossCertificateCostEur: string | null;
  freeAllocationSavingsEur: string | null;
  claimedCarbonCreditEur: string;
  confirmedCarbonCreditEur: string;
  carbonCreditStatus:
    | "none"
    | "reported_unverified"
    | "verified_eligible"
    | "ineligible_basis";
  indicativeNetLiabilityEur: string | null;
  defaultReference: DefaultReference | null;
  defaultScenarioEmissions: string | null;
  defaultScenarioNetLiabilityEur: string | null;
  /** Positive means actuals cost less than default; negative means actuals cost more than default */
  defaultVsActualDeltaEur: string | null;
  classifiedFindings: ClassifiedFinding[];
};

export type ThresholdAssessment = {
  thresholdTonnes: "50";
  declarationCoveredTonnes: string;
  ytdCoveredTonnes: string | null;
  combinedCoveredTonnes: string | null;
  excludedElectricityMwh: string;
  excludedHydrogenTonnes: string;
  status: "above_threshold" | "at_or_below_threshold" | "unknown_incomplete_year";
  note: string;
};

export type DeclarationFinanceSummary = {
  datasetVersion: string;
  sefaRegulation: string;
  priceSource: PriceSource;
  etsPriceEur: string;
  effectiveQuarter?: string;
  estimateStatus: "indicative_scenario" | "incomplete_inputs";
  missingInputs: string[];
  totalGrossReportedEmissions: string;
  totalApplicableEmissions: string | null;
  totalFreeAllocationAdjustment: string | null;
  totalRemainingCertificates: string | null;
  totalClaimedCarbonCreditEur: string;
  totalConfirmedCarbonCreditEur: string;
  totalIndicativeNetLiabilityEur: string | null;
  totalDefaultScenarioLiabilityEur: string | null;
  totalDefaultVsActualDeltaEur: string | null;
  threshold: ThresholdAssessment;
  rows: RowFinanceResult[];
};

// High-precision Decimal parser (supports up to 30 fractional digits for exact products)
const safeDec = (value?: string | null): D | null => {
  if (value == null) return null;
  const trimmed = String(value).trim();
  if (!trimmed || !/^-?\d{1,15}(\.\d{1,30})?$/.test(trimmed)) return null;
  return new D(trimmed);
};

export function parseReportingYear(period: string): number | null {
  const m = /^(\d{4})(?:-Q[1-4])?$/.exec(period.trim());
  if (!m) return null;
  const y = Number(m[1]);
  return y >= 2026 && y <= 2099 ? y : null;
}

/**
 * Art. 2a / Annex VII 50-tonne cumulative annual threshold assessment.
 * - Excludes electricity (27160000), hydrogen (2804*), non-Annex I codes, and EU/exempt origins.
 * - Never confirms exemption when fullYearComplete is false, even if YTD mass is provided.
 */
export function assessAnnualThreshold(
  rows: Row[],
  ytdCoveredTonnes?: string,
  fullYearComplete = false,
): ThresholdAssessment {
  let covered = new D(0);
  let elecMwh = new D(0);
  let hydroT = new D(0);

  for (const row of rows) {
    if (!category(row.cn)) continue;
    if (row.origin && EU_AND_EXEMPT.has(row.origin.toUpperCase())) continue;
    const mass = safeDec(row.mass);
    if (!mass || mass.lte(0)) continue;
    if (row.cn === "27160000") {
      elecMwh = elecMwh.plus(mass);
    } else if (row.cn.startsWith("2804")) {
      hydroT = hydroT.plus(mass);
    } else if (!isExemptFrom50tThreshold(row.cn)) {
      covered = covered.plus(mass);
    }
  }

  const ytd = safeDec(ytdCoveredTonnes);
  const combined = ytd ? covered.plus(ytd) : covered;

  if (covered.gt(50) || combined.gt(50)) {
    return {
      thresholdTonnes: "50",
      declarationCoveredTonnes: covered.toFixed(),
      ytdCoveredTonnes: ytd ? ytd.toFixed() : null,
      combinedCoveredTonnes: combined.toFixed(),
      excludedElectricityMwh: elecMwh.toFixed(),
      excludedHydrogenTonnes: hydroT.toFixed(),
      status: "above_threshold",
      note: "Cumulative covered imports exceed 50 tonnes (Art. 2a). All covered goods for the calendar year are subject to CBAM obligations.",
    };
  }

  if (fullYearComplete) {
    const onlyExcluded = covered.eq(0) && (elecMwh.gt(0) || hydroT.gt(0));
    return {
      thresholdTonnes: "50",
      declarationCoveredTonnes: covered.toFixed(),
      ytdCoveredTonnes: ytd ? ytd.toFixed() : null,
      combinedCoveredTonnes: combined.toFixed(),
      excludedElectricityMwh: elecMwh.toFixed(),
      excludedHydrogenTonnes: hydroT.toFixed(),
      status: "at_or_below_threshold",
      note: onlyExcluded
        ? "Only electricity/hydrogen imports are present; the Art. 2a 50-tonne exemption does not apply to electricity or hydrogen."
        : "Confirmed full-year covered imports are at or below the 50-tonne threshold (Art. 2a). Electricity and hydrogen are excluded from this threshold.",
    };
  }

  return {
    thresholdTonnes: "50",
    declarationCoveredTonnes: covered.toFixed(),
    ytdCoveredTonnes: ytd ? ytd.toFixed() : null,
    combinedCoveredTonnes: ytd ? combined.toFixed() : null,
    excludedElectricityMwh: elecMwh.toFixed(),
    excludedHydrogenTonnes: hydroT.toFixed(),
    status: "unknown_incomplete_year",
    note: "Cumulative covered imports are ≤ 50 tonnes so far, but exemption cannot be confirmed until full-year importer tonnage is complete (Art. 2a).",
  };
}

export function calculateRowFinance(
  row: Row,
  meta: RowMetadata,
  inputs: FinanceInputs,
): RowFinanceResult {
  const verified = check(row);
  const classifiedFindings: ClassifiedFinding[] = verified.errors.map((e) => ({
    ...e,
    classification: classifyRule(e.id),
  }));
  const scope = annexIIScope(row.cn);
  const year = parseReportingYear(row.period);
  const mass = safeDec(row.mass);
  const directRaw = safeDec(row.direct);
  const electricityRaw = safeDec(row.electricity);
  const gridFactorRaw = safeDec(row.gridFactor);
  const indirect =
    electricityRaw !== null && gridFactorRaw !== null
      ? electricityRaw.times(gridFactorRaw)
      : null;
  const basis: EmissionsBasis = meta.emissionsBasis ?? "supplier_unverified";
  const isDefaultBasis = basis === "official_default";
  const precursorTotalRaw = safeDec(row.precursorEmissions);
  const precursorMass = safeDec(row.precursorMass) ?? new D(0);
  const precursorTotal = precursorTotalRaw ?? new D(0);
  const missingPrecursorEmissions =
    !isDefaultBasis && precursorMass.gt(0) && precursorTotalRaw === null;
  const etsPrice = safeDec(inputs.etsPriceEur) ?? new D(75);
  const correctionFactor = safeDec(inputs.correctionFactor) ?? new D(1);
  const missingInputs: string[] = [];

  if (!scope) missingInputs.push("Valid Annex I 8-digit CN code");
  if (!year) missingInputs.push("Valid definitive reporting year (2026+)");
  if (!mass || mass.lte(0)) missingInputs.push("Positive net mass / MWh");

  // Default reference lookup (Implementing Reg. (EU) 2025/2621 + 2025/2620)
  const defaultRef =
    scope && year
      ? lookupDefaultReference(row.cn, row.origin, year, meta.productionRoute)
      : null;
  if (scope && year && !defaultRef) {
    missingInputs.push(
      `Published CN-level benchmark & default dataset entry for CN ${row.cn}`,
    );
  }

  // Stage 1: Applicable embedded emissions (consistent with emissionsBasis — P0-03 & P1-01)
  let applicableEmissions: D | null = null;
  let applicableBounds: { lower: string; upper: string } | null = null;

  if (isDefaultBasis) {
    // Official default basis: applicable emissions = mass * published default (consistent pair with Column B)
    if (defaultRef && mass && mass.gt(0)) {
      applicableEmissions = mass.times(defaultRef.applicableValue);
    } else {
      missingInputs.push("Published default SEE value for official-default basis");
    }
  } else if (scope === "electricity_mwh") {
    if (directRaw !== null && directRaw.gt(0)) {
      applicableEmissions = directRaw;
    } else if (indirect !== null) {
      applicableEmissions = indirect;
    } else {
      missingInputs.push("Electricity emissions or metered MWh × grid factor");
    }
  } else if (scope === "direct_and_indirect") {
    if (directRaw === null) {
      missingInputs.push("Direct emissions (tCO2e)");
    }
    if (indirect === null) {
      missingInputs.push("Electricity (MWh) and grid emission factor");
    }
    if (missingPrecursorEmissions) {
      missingInputs.push(
        "Precursor emissions (tCO2e) required when precursor mass is positive",
      );
    }
    if (directRaw !== null && indirect !== null && !missingPrecursorEmissions) {
      applicableEmissions = directRaw.plus(indirect).plus(precursorTotal);
    }
  } else if (scope === "direct_only") {
    if (directRaw === null) {
      missingInputs.push("Direct emissions (tCO2e)");
    } else if (missingPrecursorEmissions) {
      missingInputs.push(
        "Precursor emissions (tCO2e) required when precursor mass is positive",
      );
    } else if (precursorTotal.eq(0)) {
      applicableEmissions = directRaw;
    } else {
      const precDirect = safeDec(meta.precursorDirectEmissions);
      if (precDirect !== null && precDirect.gte(0) && precDirect.lte(precursorTotal)) {
        applicableEmissions = directRaw.plus(precDirect);
      } else {
        applicableEmissions = null;
        applicableBounds = {
          lower: directRaw.toFixed(),
          upper: directRaw.plus(precursorTotal).toFixed(),
        };
        missingInputs.push(
          "Direct vs. indirect split for precursor emissions (Annex II direct-only good)",
        );
      }
    }
  }

  // Stage 2: Specific Embedded Free Allocation (Implementing Reg. (EU) 2025/2620, Equations 2-4 — P0-02)
  const cbamFactorStr = year ? getCbamFactor(year) : null;
  const cbamFactor = cbamFactorStr !== null ? new D(cbamFactorStr) : null;
  let sefaMethod: RowFinanceResult["sefaMethod"] = "incomplete";
  let freeAllocationAdj: D | null = null;

  if (scope === "electricity_mwh") {
    sefaMethod = "electricity_zero";
    freeAllocationAdj = new D(0);
  } else if (mass && mass.gt(0) && cbamFactor && defaultRef) {
    const isComplex = precursorMass.gt(0) || precursorTotal.gt(0);
    if (isDefaultBasis) {
      // Column B default benchmark already incorporates precursor free allocation
      if (defaultRef.defaultBenchmarkB !== null) {
        sefaMethod = "column_b_default";
        freeAllocationAdj = mass
          .times(defaultRef.defaultBenchmarkB)
          .times(cbamFactor)
          .times(correctionFactor);
      } else {
        missingInputs.push("Column B default SEFA benchmark");
      }
    } else {
      // Column A actual path: Equation 4 = mass * (processBenchmarkA * cbamFactor * correctionFactor + weightedPrecursorSefa)
      if (defaultRef.processBenchmarkA !== null) {
        const processComponent = new D(defaultRef.processBenchmarkA)
          .times(cbamFactor)
          .times(correctionFactor);
        if (!isComplex) {
          sefaMethod = "column_a_actual";
          freeAllocationAdj = mass.times(processComponent);
        } else {
          const precSefa = safeDec(meta.precursorSefa);
          if (precSefa !== null && precSefa.gte(0)) {
            sefaMethod = "column_a_actual";
            // Precursor SEFA already incorporates its own reporting period's adjustment — do NOT re-multiply by cbamFactor!
            freeAllocationAdj = mass.times(processComponent.plus(precSefa));
          } else {
            sefaMethod = "incomplete";
            missingInputs.push(
              "Precursor specific embedded free allocation (precursorSefa) for Column A complex good",
            );
          }
        }
      } else {
        missingInputs.push("Column A process benchmark");
      }
    }
  }

  // Stage 3: Remaining certificate obligation
  let remainingCerts: D | null = null;
  let grossCertCost: D | null = null;
  let faSavingsEur: D | null = null;

  if (applicableEmissions !== null && freeAllocationAdj !== null) {
    remainingCerts = D.max(0, applicableEmissions.minus(freeAllocationAdj));
    grossCertCost = applicableEmissions.times(etsPrice);
    faSavingsEur = D.min(applicableEmissions, freeAllocationAdj).times(etsPrice);
  }

  // Stage 4: Evidence-qualified Article 9(1)-(4) carbon price credit (P0-04)
  const carbonPaidRaw = safeDec(row.carbonPaid) ?? new D(0);
  const fxRate =
    meta.carbonPriceCurrency && meta.carbonPriceCurrency.toUpperCase() !== "EUR"
      ? safeDec(meta.carbonPriceFxRate)
      : new D(1);
  const rebate = safeDec(meta.carbonPriceRebateEur) ?? new D(0);
  const effectivePaidEur =
    fxRate && fxRate.gt(0)
      ? D.max(0, carbonPaidRaw.times(fxRate).minus(rebate))
      : new D(0);

  let claimedCreditEur = new D(0);
  let confirmedCreditEur = new D(0);
  let carbonCreditStatus: RowFinanceResult["carbonCreditStatus"] = "none";

  if (isDefaultBasis) {
    // Art. 9(4): only yearly default carbon prices apply on default-based emissions
    const defaultCpRate = safeDec(meta.defaultCarbonPricePerTonneEur);
    if (defaultCpRate && defaultCpRate.gt(0) && remainingCerts !== null && row.origin && year) {
      const capEur = remainingCerts.times(etsPrice);
      confirmedCreditEur = D.min(capEur, remainingCerts.times(defaultCpRate));
      claimedCreditEur = confirmedCreditEur;
      carbonCreditStatus = "verified_eligible";
    } else if (effectivePaidEur.gt(0)) {
      claimedCreditEur = new D(0);
      confirmedCreditEur = new D(0);
      carbonCreditStatus = "ineligible_basis";
    }
  } else if (effectivePaidEur.gt(0)) {
    if (basis === "verified_actual" && meta.carbonPriceVerified && row.proof.trim()) {
      claimedCreditEur = effectivePaidEur;
      if (remainingCerts !== null) {
        confirmedCreditEur = D.min(remainingCerts.times(etsPrice), effectivePaidEur);
      }
      carbonCreditStatus = "verified_eligible";
    } else if (basis === "planning_assumption" || basis === "unknown") {
      claimedCreditEur = effectivePaidEur;
      confirmedCreditEur = new D(0);
      carbonCreditStatus = "ineligible_basis";
    } else {
      claimedCreditEur = effectivePaidEur;
      confirmedCreditEur = new D(0);
      carbonCreditStatus = "reported_unverified";
    }
  }

  // Stage 5: Indicative net liability
  const netLiabilityEur =
    remainingCerts !== null
      ? D.max(0, remainingCerts.times(etsPrice).minus(confirmedCreditEur))
      : null;

  // Stage 6: Default comparison scenario (strictly Column B + Art. 9(4) — NEVER carries actual payment credits!)
  let defaultScenarioEmissions: D | null = null;
  let defaultScenarioNetEur: D | null = null;
  let defaultVsActualDeltaEur: D | null = null;

  if (defaultRef && mass && mass.gt(0) && cbamFactor) {
    defaultScenarioEmissions = mass.times(defaultRef.applicableValue);
    const defaultFa =
      scope === "electricity_mwh"
        ? new D(0)
        : defaultRef.defaultBenchmarkB !== null
          ? mass
              .times(defaultRef.defaultBenchmarkB)
              .times(cbamFactor)
              .times(correctionFactor)
          : null;
    if (defaultFa !== null) {
      const defaultRem = D.max(0, defaultScenarioEmissions.minus(defaultFa));
      const defaultCpRate = safeDec(meta.defaultCarbonPricePerTonneEur);
      const defaultCpCredit =
        defaultCpRate && defaultCpRate.gt(0) && row.origin && year
          ? D.min(defaultRem.times(etsPrice), defaultRem.times(defaultCpRate))
          : new D(0);
      defaultScenarioNetEur = D.max(
        0,
        defaultRem.times(etsPrice).minus(defaultCpCredit),
      );
      if (netLiabilityEur !== null) {
        defaultVsActualDeltaEur = defaultScenarioNetEur.minus(netLiabilityEur);
      }
    }
  }

  const estimateStatus =
    missingInputs.length === 0 && netLiabilityEur !== null
      ? "indicative_scenario"
      : "incomplete_inputs";

  return {
    rowId: meta.rowId,
    cn: row.cn,
    category: verified.category,
    annexIIScope: scope,
    reportingYear: year,
    emissionsBasis: basis,
    estimateStatus,
    missingInputs,
    grossReportedEmissions: verified.total,
    applicableEmissions: applicableEmissions?.toDecimalPlaces(6).toFixed() ?? null,
    applicableEmissionsBounds: applicableBounds,
    sefaMethod,
    cbamFactor: cbamFactorStr,
    freeAllocationAdjustment: freeAllocationAdj?.toDecimalPlaces(6).toFixed() ?? null,
    remainingCertificates: remainingCerts?.toDecimalPlaces(6).toFixed() ?? null,
    grossCertificateCostEur: grossCertCost?.toFixed(2) ?? null,
    freeAllocationSavingsEur: faSavingsEur?.toFixed(2) ?? null,
    claimedCarbonCreditEur: claimedCreditEur.toFixed(2),
    confirmedCarbonCreditEur: confirmedCreditEur.toFixed(2),
    carbonCreditStatus,
    indicativeNetLiabilityEur: netLiabilityEur?.toFixed(2) ?? null,
    defaultReference: defaultRef,
    defaultScenarioEmissions: defaultScenarioEmissions?.toDecimalPlaces(6).toFixed() ?? null,
    defaultScenarioNetLiabilityEur: defaultScenarioNetEur?.toFixed(2) ?? null,
    defaultVsActualDeltaEur: defaultVsActualDeltaEur?.toFixed(2) ?? null,
    classifiedFindings,
  };
}

export function calculateDeclarationFinance(
  rows: Row[],
  metadata: RowMetadata[],
  inputs: FinanceInputs,
): DeclarationFinanceSummary {
  const rowResults = rows.map((row, idx) =>
    calculateRowFinance(
      row,
      metadata[idx] ?? { rowId: `row-${idx + 1}` },
      inputs,
    ),
  );

  const missingSet = new Set<string>();
  for (const r of rowResults) {
    for (const m of r.missingInputs) missingSet.add(m);
  }

  const sumOrNull = (
    getter: (r: RowFinanceResult) => string | null,
    places: number,
    fixedTrailing = false,
  ): string | null => {
    let acc = new D(0);
    for (const r of rowResults) {
      const v = getter(r);
      if (v === null) return null;
      acc = acc.plus(v);
    }
    return fixedTrailing ? acc.toFixed(places) : acc.toDecimalPlaces(places).toFixed();
  };

  const sumAlways = (
    getter: (r: RowFinanceResult) => string,
    places: number,
    fixedTrailing = false,
  ) => {
    const acc = rowResults.reduce((a, r) => a.plus(getter(r)), new D(0));
    return fixedTrailing ? acc.toFixed(places) : acc.toDecimalPlaces(places).toFixed();
  };

  const totalNet = sumOrNull((r) => r.indicativeNetLiabilityEur, 2, true);
  const totalDef = sumOrNull((r) => r.defaultScenarioNetLiabilityEur, 2, true);

  return {
    datasetVersion: DATASET_VERSION,
    sefaRegulation: SEFA_REGULATION,
    priceSource: inputs.priceSource,
    etsPriceEur: (safeDec(inputs.etsPriceEur) ?? new D(75)).toFixed(2),
    effectiveQuarter: inputs.effectiveQuarter,
    estimateStatus:
      missingSet.size === 0 && totalNet !== null
        ? "indicative_scenario"
        : "incomplete_inputs",
    missingInputs: [...missingSet],
    totalGrossReportedEmissions: sumAlways((r) => r.grossReportedEmissions, 6),
    totalApplicableEmissions: sumOrNull((r) => r.applicableEmissions, 6),
    totalFreeAllocationAdjustment: sumOrNull((r) => r.freeAllocationAdjustment, 6),
    totalRemainingCertificates: sumOrNull((r) => r.remainingCertificates, 6),
    totalClaimedCarbonCreditEur: sumAlways((r) => r.claimedCarbonCreditEur, 2, true),
    totalConfirmedCarbonCreditEur: sumAlways((r) => r.confirmedCarbonCreditEur, 2, true),
    totalIndicativeNetLiabilityEur: totalNet,
    totalDefaultScenarioLiabilityEur: totalDef,
    totalDefaultVsActualDeltaEur:
      totalDef !== null && totalNet !== null
        ? new D(totalDef).minus(totalNet).toFixed(2)
        : null,
    threshold: assessAnnualThreshold(
      rows,
      inputs.ytdCoveredTonnes,
      inputs.fullYearComplete,
    ),
    rows: rowResults,
  };
}
