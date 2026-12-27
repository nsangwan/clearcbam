import { createHash } from "node:crypto";
import { isSampleRow, normalize, type Row } from "./verifier";
import { compile } from "./xmlCompiler";
import {
  calculateDeclarationFinance,
  type DeclarationFinanceSummary,
  type FinanceInputs,
  type RowMetadata,
} from "./cbamFinance";
import { buildCbamWorkbookXlsx } from "./xlsxBuilder";
import {
  buildManagementMemoHtml,
  buildManagementMemoMarkdown,
  buildSupplierChasePack,
} from "./deliverables";

export type ExportBundleRequest = {
  rows: unknown;
  metadata?: RowMetadata[];
  financeInputs?: Partial<FinanceInputs>;
  clientIdempotencyKey?: string;
};

export type CompiledBundle = {
  rows: Row[];
  sampleOnly: boolean;
  declarationHash: string;
  idempotencyKey: string;
  compileReport: ReturnType<typeof compile>;
  finance: DeclarationFinanceSummary;
  xmlDigestSha256?: string;
  xlsxBase64?: string;
  memoHtml?: string;
  memoMarkdown?: string;
  supplierChaseTxt: string;
};

function hasCustomMetadata(metadata?: RowMetadata[]): boolean {
  if (!metadata || metadata.length === 0) return false;
  return metadata.some(
    (m) =>
      !!m.productionRoute ||
      (!!m.emissionsBasis && m.emissionsBasis !== "supplier_unverified") ||
      !!m.precursorDirectEmissions ||
      !!m.precursorIndirectEmissions ||
      !!m.precursorSefa ||
      !!m.carbonPriceVerified ||
      !!m.carbonPriceRebateEur ||
      !!m.defaultCarbonPricePerTonneEur,
  );
}

export function isEligibleFreeSample(
  rows: Row[],
  metadata?: RowMetadata[],
): boolean {
  if (!rows.length) return false;
  if (!rows.every(isSampleRow)) return false;
  return !hasCustomMetadata(metadata);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function bundleIdentity(workspace: string, req: ExportBundleRequest) {
  const rows = normalize(req.rows);
  const metadata: RowMetadata[] = rows.map(
    (_, idx) => req.metadata?.[idx] ?? { rowId: `row-${idx + 1}` },
  );
  const financeInputs: FinanceInputs = {
    etsPriceEur: req.financeInputs?.etsPriceEur || "75",
    priceSource: req.financeInputs?.priceSource || "user_planning_scenario",
    effectiveQuarter: req.financeInputs?.effectiveQuarter,
    correctionFactor: req.financeInputs?.correctionFactor,
    ytdCoveredTonnes: req.financeInputs?.ytdCoveredTonnes,
    fullYearComplete: req.financeInputs?.fullYearComplete,
  };

  const sampleOnly = isEligibleFreeSample(rows, req.metadata);
  const declarationHash = createHash("sha256")
    .update(JSON.stringify({ rows, metadata, financeInputs }))
    .digest("hex");
  const requestNonce =
    req.clientIdempotencyKey && /^[A-Za-z0-9._:-]{8,128}$/.test(req.clientIdempotencyKey)
      ? req.clientIdempotencyKey
      : crypto.randomUUID();
  const idempotencyKey = createHash("sha256")
    .update(`${workspace}:${declarationHash}:${requestNonce}:bundle-v2`)
    .digest("hex");

  return { rows, metadata, financeInputs, declarationHash, idempotencyKey, sampleOnly };
}

/**
 * Builds and validates ALL filing bundle artifacts BEFORE any entitlement spend occurs.
 */
export function prepareExportBundle(
  workspace: string,
  req: ExportBundleRequest,
): CompiledBundle {
  const { rows, metadata, financeInputs, declarationHash, idempotencyKey, sampleOnly } =
    bundleIdentity(workspace, req);
  const compileReport = compile(rows);
  const finance = calculateDeclarationFinance(rows, metadata, financeInputs);
  const supplierChaseTxt = buildSupplierChasePack(rows, finance);

  if (!compileReport.xml) {
    return {
      rows,
      sampleOnly,
      declarationHash,
      idempotencyKey,
      compileReport,
      finance,
      supplierChaseTxt,
    };
  }

  const xmlDigestSha256 = createHash("sha256")
    .update(compileReport.xml)
    .digest("hex");
  const xlsxBytes = buildCbamWorkbookXlsx(rows, finance);
  const xlsxBase64 = uint8ToBase64(xlsxBytes);
  const memoHtml = buildManagementMemoHtml(rows, finance, xmlDigestSha256);
  const memoMarkdown = buildManagementMemoMarkdown(
    rows,
    finance,
    xmlDigestSha256,
  );

  return {
    rows,
    sampleOnly,
    declarationHash,
    idempotencyKey,
    compileReport,
    finance,
    xmlDigestSha256,
    xlsxBase64,
    memoHtml,
    memoMarkdown,
    supplierChaseTxt,
  };
}
