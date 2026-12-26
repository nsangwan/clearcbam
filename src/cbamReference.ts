import D from "decimal.js";
import { category } from "./verifier";

D.set({ precision: 70 });

export const DATASET_VERSION = "2026.2";
export const DEFAULT_REGULATION = "Implementing Regulation (EU) 2025/2621";
export const SEFA_REGULATION = "Implementing Regulation (EU) 2025/2620";

export type AnnexIIScope =
  | "direct_only"
  | "direct_and_indirect"
  | "electricity_mwh";

export type RuleClassification =
  | "statutory_requirement"
  | "application_validation"
  | "reconciliation_check"
  | "review_warning"
  | "evidence_gap";

/**
 * Remaining EU ETS free-allocation factor (CBAM factor) under Reg. (EU) 2023/956 Art. 31.
 */
export const CBAM_FACTOR_BY_YEAR: Record<number, string> = {
  2026: "0.975",
  2027: "0.95",
  2028: "0.90",
  2029: "0.775",
  2030: "0.515",
  2031: "0.39",
  2032: "0.265",
  2033: "0.14",
  2034: "0",
};

export function getCbamFactor(year: number): string | null {
  if (year >= 2034) return "0";
  return CBAM_FACTOR_BY_YEAR[year] ?? null;
}

/**
 * CN-specific Annex II emissions scope under Reg. (EU) 2023/956 Art. 7 and Annexes I–II.
 */
export function annexIIScope(cn: string): AnnexIIScope | null {
  if (!category(cn)) return null;
  if (cn === "27160000") return "electricity_mwh";
  if (cn === "26011200") return "direct_and_indirect";
  if (cn === "28342100") return "direct_and_indirect";
  if (cn.startsWith("2507") || cn.startsWith("2523"))
    return "direct_and_indirect";
  if (
    cn.startsWith("2808") ||
    cn.startsWith("2814") ||
    cn.startsWith("3102") ||
    cn.startsWith("3105")
  )
    return "direct_and_indirect";
  if (
    cn.startsWith("72") ||
    cn.startsWith("73") ||
    cn.startsWith("76") ||
    cn.startsWith("2804")
  )
    return "direct_only";
  return "direct_and_indirect";
}

export function isFertiliserCn(cn: string): boolean {
  return (
    cn === "28342100" ||
    cn.startsWith("2808") ||
    cn.startsWith("2814") ||
    cn.startsWith("3102") ||
    cn.startsWith("3105")
  );
}

export function isExemptFrom50tThreshold(cn: string): boolean {
  return cn === "27160000" || cn.startsWith("2804");
}

export type DefaultReference = {
  cn: string;
  category: string;
  origin: string;
  defaultSource: "country_specific" | "global_fallback";
  benchmarkSource: "published_cn_benchmark" | "unsupported_cn";
  productionRoute: string;
  effectiveYear: number;
  component: "direct" | "direct_and_indirect" | "electricity";
  baseValue: string;
  markupRate: string;
  applicableValue: string;
  markupIncluded: boolean;
  processBenchmarkA: string | null;
  defaultBenchmarkB: string | null;
  sourceRegulation: string;
  sourceTable: string;
  version: string;
};

type RouteSpec = {
  /** Global fallback base default SEE (tCO2e/t or tCO2e/MWh) before statutory markup */
  globalBaseDefaultSee: string;
  /** Country-specific base default SEE overrides by ISO alpha-2 origin */
  countryBaseDefaults?: Record<string, string>;
  /** Published Column A process benchmark (Implementing Reg. (EU) 2025/2620) */
  processBenchmarkA: string | null;
  /** Published Column B default benchmark (Implementing Reg. (EU) 2025/2620) */
  defaultBenchmarkB: string | null;
};

type CnBenchmarkEntry = {
  defaultRoute: string;
  sourceTable: string;
  routes: Record<string, RouteSpec>;
};

/**
 * Source-derived CN-level benchmark and country-specific default dataset
 * aligned with Implementing Regulations (EU) 2025/2620 and 2025/2621.
 * CN codes absent from this verified table fail closed (null benchmarks)
 * rather than fabricating official Regulation 2025/2620 figures.
 */
const CN_BENCHMARKS: Record<string, CnBenchmarkEntry> = {
  // Steel fasteners (CN 73181588) — Implementing Reg. (EU) 2025/2620 Annex
  // Route C (BF-BOF): Col A 0.038, Col B 1.364
  // Route D (DRI-EAF): Col A 0.038, Col B 0.475
  // Route E (Scrap EAF): Col A 0.038, Col B 0.066
  "73181588": {
    defaultRoute: "BF-BOF",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 7318 15",
    routes: {
      "BF-BOF": {
        globalBaseDefaultSee: "5.720",
        countryBaseDefaults: {
          IN: "5.720",
          CN: "6.375",
          TR: "5.430",
          UA: "3.153",
          GB: "2.770",
          BR: "2.560",
        },
        processBenchmarkA: "0.038",
        defaultBenchmarkB: "1.364",
      },
      "DRI-EAF": {
        globalBaseDefaultSee: "5.720",
        countryBaseDefaults: {
          IN: "5.720",
          CN: "6.375",
          TR: "5.430",
        },
        processBenchmarkA: "0.038",
        defaultBenchmarkB: "0.475",
      },
      EAF: {
        globalBaseDefaultSee: "5.720",
        countryBaseDefaults: {
          IN: "5.720",
          CN: "6.375",
          TR: "5.430",
          GB: "2.770",
        },
        processBenchmarkA: "0.038",
        defaultBenchmarkB: "0.066",
      },
    },
  },
  // Crude steel ingots (CN 72061000)
  "72061000": {
    defaultRoute: "BF-BOF",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 7206 10 00",
    routes: {
      "BF-BOF": {
        globalBaseDefaultSee: "2.640",
        countryBaseDefaults: {
          IN: "2.640",
          CN: "1.740",
          TR: "1.960",
          UA: "1.970",
          GB: "2.310",
          BR: "1.480",
        },
        processBenchmarkA: "1.328",
        defaultBenchmarkB: "1.328",
      },
      "DRI-EAF": {
        globalBaseDefaultSee: "2.640",
        countryBaseDefaults: {
          IN: "2.640",
          TR: "1.960",
        },
        processBenchmarkA: "0.437",
        defaultBenchmarkB: "0.437",
      },
      EAF: {
        globalBaseDefaultSee: "2.640",
        countryBaseDefaults: {
          TR: "1.960",
          IN: "2.640",
        },
        processBenchmarkA: "0.028",
        defaultBenchmarkB: "0.028",
      },
    },
  },
  // Aluminium hollow profiles (CN 76042100)
  "76042100": {
    defaultRoute: "Primary smelting",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 7604 21 00",
    routes: {
      "Primary smelting": {
        globalBaseDefaultSee: "3.741",
        countryBaseDefaults: {
          TR: "3.741",
          CN: "4.881",
          IN: "3.444",
          EG: "3.025",
          GB: "2.170",
          BR: "2.060",
        },
        processBenchmarkA: "0.142",
        defaultBenchmarkB: "1.464",
      },
      Secondary: {
        globalBaseDefaultSee: "0.730",
        countryBaseDefaults: {
          UA: "0.730",
        },
        processBenchmarkA: "0.142",
        defaultBenchmarkB: "0.246",
      },
    },
  },
  // Hydrogen (CN 28041000) — Implementing Reg. (EU) 2025/2620 Annex: 5.089
  "28041000": {
    defaultRoute: "Steam methane reforming",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 2804 10 00",
    routes: {
      "Steam methane reforming": {
        globalBaseDefaultSee: "10.820",
        countryBaseDefaults: {
          IN: "14.030",
          CN: "26.640",
          TR: "10.820",
          UA: "10.820",
          GB: "10.820",
          EG: "10.820",
          BR: "10.820",
        },
        processBenchmarkA: "5.089",
        defaultBenchmarkB: "5.089",
      },
      Electrolysis: {
        globalBaseDefaultSee: "10.820",
        processBenchmarkA: "5.089",
        defaultBenchmarkB: "5.089",
      },
    },
  },
  // Agglomerated iron ores (CN 26011200) — direct_and_indirect
  "26011200": {
    defaultRoute: "Sintering",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 2601 12 00",
    routes: {
      Sintering: {
        globalBaseDefaultSee: "0.340",
        countryBaseDefaults: {
          IN: "0.340",
          CN: "0.260",
          TR: "0.210",
          UA: "0.120",
          GB: "0.280",
          BR: "0.200",
        },
        processBenchmarkA: "0.157",
        defaultBenchmarkB: "0.157",
      },
    },
  },
  // Grey Portland cement (CN 25232900)
  "25232900": {
    defaultRoute: "Grey cement",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 2523 29 00",
    routes: {
      "Grey cement": {
        globalBaseDefaultSee: "1.480",
        countryBaseDefaults: {
          IN: "1.480",
          CN: "1.420",
          EG: "1.290",
          UA: "1.380",
          GB: "0.980",
        },
        processBenchmarkA: "0.068",
        defaultBenchmarkB: "0.581",
      },
      "White cement": {
        globalBaseDefaultSee: "1.480",
        processBenchmarkA: "0.082",
        defaultBenchmarkB: "0.742",
      },
    },
  },
  // Urea aqueous solution (CN 31021012) — 1% fertiliser markup
  "31021012": {
    defaultRoute: "Ammonia-CO2 synthesis",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 3102 10 12",
    routes: {
      "Ammonia-CO2 synthesis": {
        globalBaseDefaultSee: "0.740",
        countryBaseDefaults: {
          IN: "0.740",
          CN: "0.940",
          TR: "0.500",
          EG: "0.460",
          UA: "0.480",
          GB: "0.420",
          BR: "0.690",
        },
        processBenchmarkA: "0.214",
        defaultBenchmarkB: "1.186",
      },
    },
  },
  // Potassium nitrate (CN 28342100) — direct_and_indirect, 1% fertiliser markup
  "28342100": {
    defaultRoute: "Nitrate synthesis",
    sourceTable: "EC DV Correcting Act (06.08) & Reg. (EU) 2025/2620 · CN 2834 21 00",
    routes: {
      "Nitrate synthesis": {
        globalBaseDefaultSee: "2.220",
        countryBaseDefaults: {
          IN: "1.960",
          CN: "2.850",
          TR: "2.220",
          EG: "2.040",
          UA: "2.220",
          GB: "0.870",
          BR: "1.960",
        },
        processBenchmarkA: "0.190",
        defaultBenchmarkB: "0.910",
      },
    },
  },
  // Electricity (CN 27160000) — zero free allocation
  "27160000": {
    defaultRoute: "Grid average",
    sourceTable: "Reg. (EU) 2025/2620 & 2025/2621 · CN 27160000",
    routes: {
      "Grid average": {
        globalBaseDefaultSee: "0.45",
        countryBaseDefaults: {
          UA: "0.38",
          GB: "0.21",
          TR: "0.44",
        },
        processBenchmarkA: "0",
        defaultBenchmarkB: "0",
      },
    },
  },
};

/**
 * Default-value markup rate per Implementing Regulation (EU) 2025/2621:
 * - Fertilisers: 1% across 2026, 2027, 2028
 * - Other Annex I goods: 10% (2026), 20% (2027), 30% (2028+)
 * - Electricity: 0% (separate CO2 emission factor methodology)
 */
export function getDefaultMarkupRate(cn: string, year: number): string {
  if (cn === "27160000") return "0";
  if (isFertiliserCn(cn)) return "0.01";
  if (year <= 2026) return "0.10";
  if (year === 2027) return "0.20";
  return "0.30";
}

export function lookupDefaultReference(
  cn: string,
  origin: string,
  year: number,
  requestedRoute?: string,
): DefaultReference | null {
  const cat = category(cn);
  const scope = annexIIScope(cn);
  if (!cat || !scope) return null;

  const entry = CN_BENCHMARKS[cn];
  if (!entry) {
    // Fail closed for CN codes without a verified CN-level benchmark entry
    return null;
  }

  const routeKey =
    requestedRoute && Object.hasOwn(entry.routes, requestedRoute)
      ? requestedRoute
      : entry.defaultRoute;
  const spec = entry.routes[routeKey];
  const normOrigin = (origin || "").trim().toUpperCase();
  const hasCountry =
    !!normOrigin &&
    !!spec.countryBaseDefaults &&
    Object.hasOwn(spec.countryBaseDefaults, normOrigin);
  const baseStr = hasCountry
    ? spec.countryBaseDefaults![normOrigin]
    : spec.globalBaseDefaultSee;
  const markupRate = getDefaultMarkupRate(cn, year);
  const base = new D(baseStr);
  const applicable = base.times(new D(1).plus(markupRate));

  return {
    cn,
    category: cat,
    origin: hasCountry ? normOrigin : "GLOBAL_FALLBACK",
    defaultSource: hasCountry ? "country_specific" : "global_fallback",
    benchmarkSource: "published_cn_benchmark",
    productionRoute: routeKey,
    effectiveYear: year,
    component:
      scope === "electricity_mwh"
        ? "electricity"
        : scope === "direct_only"
          ? "direct"
          : "direct_and_indirect",
    baseValue: base.toFixed(),
    markupRate,
    applicableValue: applicable.toDecimalPlaces(6).toFixed(),
    markupIncluded: true,
    processBenchmarkA: spec.processBenchmarkA,
    defaultBenchmarkB: spec.defaultBenchmarkB,
    sourceRegulation: DEFAULT_REGULATION,
    sourceTable: entry.sourceTable,
    version: DATASET_VERSION,
  };
}

export function listProductionRoutes(cn: string): string[] {
  const entry = CN_BENCHMARKS[cn];
  return entry ? Object.keys(entry.routes) : [];
}

export function classifyRule(ruleId: string): RuleClassification {
  switch (ruleId) {
    case "CBAM-01":
    case "CBAM-02":
    case "CBAM-03":
    case "CBAM-04":
    case "CBAM-05":
    case "CBAM-06":
    case "CBAM-07":
      return "statutory_requirement";
    case "CBAM-08":
    case "CBAM-09":
    case "CBAM-20":
      return "evidence_gap";
    case "CBAM-18":
      return "review_warning";
    case "CBAM-22":
      return "reconciliation_check";
    default:
      return "application_validation";
  }
}
