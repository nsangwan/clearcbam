import type { Row } from "./verifier";
import type { DeclarationFinanceSummary } from "./cbamFinance";

function htmlEsc(s: string): string {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Generates supplier data-gap chase emails grouped by operator / installation.
 * Uses a safe placeholder for the single-use supplier portal link — never exposes live tokens.
 */
export function buildSupplierChasePack(
  rows: Row[],
  finance: DeclarationFinanceSummary,
): string {
  const grouped = new Map<
    string,
    {
      operator: string;
      installation: string;
      origin: string;
      period: string;
      cnCodes: Set<string>;
      gaps: Set<string>;
    }
  >();

  rows.forEach((row, idx) => {
    const fin = finance.rows[idx];
    const key = `${row.operator || "Unknown Operator"}||${row.installation || "Unknown Installation"}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        operator: row.operator || "[Supplier / Mill Operator Name]",
        installation: row.installation || "[Installation ID / UN-LOCODE]",
        origin: row.origin || "[Country]",
        period: row.period || "[Period]",
        cnCodes: new Set<string>(),
        gaps: new Set<string>(),
      };
      grouped.set(key, entry);
    }
    if (row.cn) entry.cnCodes.add(row.cn);
    if (fin) {
      for (const m of fin.missingInputs) entry.gaps.add(m);
      if (fin.carbonCreditStatus === "reported_unverified") {
        entry.gaps.add(
          "Accredited verification & net-of-rebate evidence for third-country carbon price paid (Art. 9)",
        );
      }
      for (const f of fin.classifiedFindings) {
        entry.gaps.add(`${f.id} (${f.classification}): ${f.message}`);
      }
    }
  });

  const sections: string[] = [];
  for (const item of grouped.values()) {
    const cnList = [...item.cnCodes].join(", ") || "[8-digit CN Code]";
    const gapLines =
      item.gaps.size > 0
        ? [...item.gaps].map((g) => `  - ${g}`).join("\n")
        : "  - Confirm accredited verification report reference and production route under Reg. (EU) 2023/956 Annex IV.";

    sections.push(
      [
        `====================================================================`,
        `Subject: EU CBAM Actual Emissions Data Request — ${item.operator} (${item.installation}) · ${item.period}`,
        `====================================================================`,
        ``,
        `Dear ${item.operator} Sustainability & Export Compliance Team,`,
        ``,
        `To prepare our EU CBAM compliance dossier under Regulation (EU) 2023/956 for reporting period ${item.period} (origin: ${item.origin}, CN code(s): ${cnList}), we require verified installation-level production data for installation ${item.installation}.`,
        ``,
        `Specific items needed to avoid EU default-value markups:`,
        gapLines,
        ``,
        `Please submit your locked production figures using our single-use supplier portal link (no account required):`,
        `  [INSERT SINGLE-USE SUPPLIER PORTAL LINK FROM CLEARCBAM]`,
        ``,
        `Required supporting references under Reg. (EU) 2023/956 Annex IV:`,
        `  1. Direct specific embedded emissions (SEE) and production route`,
        `  2. Metered electricity consumption (MWh) and documented emission factor`,
        `  3. Precursor CN codes, direct/indirect split, and precursor specific embedded free allocation (SEFA) where applicable`,
        `  4. Accredited verifier statement reference (if available) and third-country carbon price payment proof net of rebates`,
        ``,
        `Thank you for your prompt response.`,
      ].join("\n"),
    );
  }

  return sections.join("\n\n");
}

export function buildManagementMemoMarkdown(
  rows: Row[],
  finance: DeclarationFinanceSummary,
  xmlDigestSha256?: string,
): string {
  const first = rows[0];
  const now = new Date().toISOString().slice(0, 10);
  const fmtEur = (v: string | null) => (v === null ? "Incomplete inputs" : `€${v}`);

  const lines = [
    `# EU CBAM Cost & Compliance Audit Memo`,
    ``,
    `- **Date:** ${now}`,
    `- **Importer EORI:** ${first?.eori || "Missing"}`,
    `- **Reporting Period:** ${first?.period || "Missing"}`,
    `- **Line Items Checked:** ${rows.length}`,
    `- **Regulatory Dataset:** v${finance.datasetVersion} (${finance.sefaRegulation})`,
    `- **Certificate Price Basis:** €${finance.etsPriceEur}/tCO2e (${finance.priceSource}${finance.effectiveQuarter ? ` · ${finance.effectiveQuarter}` : ""})`,
    `- **Estimate Status:** ${finance.estimateStatus}`,
    ...(xmlDigestSha256
      ? [`- **ClearCBAM XML Draft SHA-256 (round-trip validated):** \`${xmlDigestSha256}\``]
      : []),
    ``,
    `## Financial Exposure Summary`,
    ``,
    `| Metric | Value |`,
    `|---|---:|`,
    `| Total Gross Reported Emissions | ${finance.totalGrossReportedEmissions} tCO2e |`,
    `| Applicable Surrender Emissions | ${finance.totalApplicableEmissions ?? "Incomplete inputs"} |`,
    `| Free Allocation Adjustment (Art. 31 SEFA) | ${finance.totalFreeAllocationAdjustment ?? "Incomplete inputs"} |`,
    `| Remaining Certificate Obligation | ${finance.totalRemainingCertificates ?? "Incomplete inputs"} |`,
    `| Claimed Foreign Carbon Credit (Unverified) | €${finance.totalClaimedCarbonCreditEur} |`,
    `| Confirmed Eligible Carbon Credit (Art. 9) | €${finance.totalConfirmedCarbonCreditEur} |`,
    `| Indicative Net CBAM Liability | ${fmtEur(finance.totalIndicativeNetLiabilityEur)} |`,
    `| Default-Value Comparison Liability (Column B) | ${fmtEur(finance.totalDefaultScenarioLiabilityEur)} |`,
    `| Default vs. Actual Cost Delta | ${fmtEur(finance.totalDefaultVsActualDeltaEur)} |`,
    ``,
    `## Annual 50-Tonne Threshold Assessment (Art. 2a)`,
    ``,
    `- **Status:** ${finance.threshold.status}`,
    `- **Declaration Covered Mass:** ${finance.threshold.declarationCoveredTonnes} t`,
    `- **Note:** ${finance.threshold.note}`,
    ``,
    `## Missing Inputs & Compliance Sign-Off Checklist`,
    ...(finance.missingInputs.length
      ? finance.missingInputs.map((m) => `- [ ] Resolve: ${m}`)
      : [`- [x] All scenario calculation inputs present`]),
    `- [ ] Confirm accredited verifier sign-off on actual emissions before EU CBAM Registry filing`,
    `- [ ] Verify that ClearCBAM XML draft fields are transcribed/mapped into the official EU CBAM Registry submission workflow`,
  ];

  return lines.join("\n");
}

/**
 * Strictly HTML-escaped, print-ready management audit memo (zero raw Markdown-to-HTML or scripts).
 */
export function buildManagementMemoHtml(
  rows: Row[],
  finance: DeclarationFinanceSummary,
  xmlDigestSha256?: string,
): string {
  const first = rows[0];
  const now = new Date().toISOString().slice(0, 10);
  const fmtEur = (v: string | null) => (v === null ? "Incomplete inputs" : `€${v}`);

  const rowTrs = rows
    .map((r, i) => {
      const f = finance.rows[i];
      return `<tr>
<td>${i + 1}</td>
<td><code>${htmlEsc(r.cn)}</code></td>
<td>${htmlEsc(r.origin)}</td>
<td>${htmlEsc(r.operator)}</td>
<td>${htmlEsc(r.mass)} ${r.cn === "27160000" ? "MWh" : "t"}</td>
<td>${htmlEsc(f?.grossReportedEmissions ?? "0")}</td>
<td>${htmlEsc(f?.sefaMethod ?? "incomplete")}</td>
<td>${htmlEsc(fmtEur(f?.indicativeNetLiabilityEur ?? null))}</td>
<td>${htmlEsc(fmtEur(f?.defaultVsActualDeltaEur ?? null))}</td>
</tr>`;
    })
    .join("\n");

  const missingLis = finance.missingInputs.length
    ? finance.missingInputs.map((m) => `<li>${htmlEsc(m)}</li>`).join("")
    : "<li>None — all scenario calculation inputs provided.</li>";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>ClearCBAM Management Audit Memo — ${htmlEsc(first?.eori ?? "")} ${htmlEsc(first?.period ?? "")}</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#131a24;max-width:920px;margin:32px auto;padding:0 20px;line-height:1.5;font-variant-numeric:tabular-nums}
h1,h2{color:#0f2942}
table{width:100%;border-collapse:collapse;margin:16px 0;font-size:13.5px}
th,td{border:1px solid #d8d1c2;padding:8px 10px;text-align:left}
th{background:#f6f4ed}
.meta{background:#fbfaf6;border:1px solid #d8d1c2;padding:14px 16px;border-radius:6px;margin:16px 0}
.note{font-size:12.5px;color:#4b5563;margin-top:24px;border-top:1px solid #d8d1c2;padding-top:12px}
</style>
</head>
<body>
<h1>EU CBAM Certificate Cost &amp; Compliance Audit Memo</h1>
<div class="meta">
  <div><strong>Date:</strong> ${htmlEsc(now)} &nbsp;|&nbsp; <strong>Importer EORI:</strong> <code>${htmlEsc(first?.eori ?? "Missing")}</code> &nbsp;|&nbsp; <strong>Period:</strong> <code>${htmlEsc(first?.period ?? "Missing")}</code></div>
  <div><strong>Dataset:</strong> v${htmlEsc(finance.datasetVersion)} (${htmlEsc(finance.sefaRegulation)}) &nbsp;|&nbsp; <strong>ETS Price:</strong> €${htmlEsc(finance.etsPriceEur)}/tCO₂e (${htmlEsc(finance.priceSource)})</div>
  <div><strong>Estimate Status:</strong> ${htmlEsc(finance.estimateStatus)}${xmlDigestSha256 ? ` &nbsp;|&nbsp; <strong>ClearCBAM XML Draft SHA-256:</strong> <code>${htmlEsc(xmlDigestSha256)}</code>` : ""}</div>
</div>
<h2>Executive Financial Summary</h2>
<table>
<tbody>
<tr><th>Total Gross Reported Emissions</th><td>${htmlEsc(finance.totalGrossReportedEmissions)} tCO₂e</td></tr>
<tr><th>Applicable Surrender Emissions</th><td>${htmlEsc(finance.totalApplicableEmissions ?? "Incomplete inputs")}</td></tr>
<tr><th>Free Allocation Adjustment (Art. 31 SEFA)</th><td>${htmlEsc(finance.totalFreeAllocationAdjustment ?? "Incomplete inputs")}</td></tr>
<tr><th>Remaining Certificate Obligation</th><td>${htmlEsc(finance.totalRemainingCertificates ?? "Incomplete inputs")}</td></tr>
<tr><th>Claimed Foreign Carbon Credit (Unverified)</th><td>€${htmlEsc(finance.totalClaimedCarbonCreditEur)}</td></tr>
<tr><th>Confirmed Eligible Carbon Credit (Art. 9)</th><td>€${htmlEsc(finance.totalConfirmedCarbonCreditEur)}</td></tr>
<tr><th>Indicative Net CBAM Liability</th><td><strong>${htmlEsc(fmtEur(finance.totalIndicativeNetLiabilityEur))}</strong></td></tr>
<tr><th>Default-Value Comparison Liability (Column B)</th><td>${htmlEsc(fmtEur(finance.totalDefaultScenarioLiabilityEur))}</td></tr>
<tr><th>Default vs. Actual Cost Delta</th><td>${htmlEsc(fmtEur(finance.totalDefaultVsActualDeltaEur))}</td></tr>
</tbody>
</table>
<h2>Line-Item Breakdown</h2>
<table>
<thead><tr><th>#</th><th>CN</th><th>Origin</th><th>Operator</th><th>Quantity</th><th>Gross tCO₂e</th><th>SEFA Method</th><th>Indicative Net</th><th>Default vs Actual</th></tr></thead>
<tbody>${rowTrs}</tbody>
</table>
<h2>Annual 50-Tonne Threshold (Art. 2a)</h2>
<p><strong>${htmlEsc(finance.threshold.status)}:</strong> ${htmlEsc(finance.threshold.note)}</p>
<h2>Missing Inputs &amp; Sign-Off Items</h2>
<ul>${missingLis}</ul>
<p class="note">This memo accompanies a ClearCBAM XML draft (round-trip validated). It is an independent preparation and cost-modeling artifact; confirm accredited verification and official EU CBAM Registry submission rules before filing.</p>
</body>
</html>`;
}
