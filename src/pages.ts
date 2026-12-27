import { samples, type Row } from "./verifier";
import { BILLING_CURRENCIES } from "./conversion";
export const routes: Record<string, [string, string, number?]> = {
  "/b2b-customs-api": [
    "White-label CBAM verification",
    "EU customs brokers and ERP vendors can check shipments across clients, collect emissions from non-EU mills and prepare XML drafts for CBAM Registry filing.",
  ],
  "/": [
    "EU carbon border shipment check",
    "Drop your customs spreadsheet, CBAM workbook, or supplier mill sheet to check embedded emissions and supplier limits before filing.",
  ],
  "/cn-7318-fasteners-cbam-calculator": [
    "CN 7318 fasteners CBAM calculator",
    "Check imported steel bolts, screws and nuts. Calculate embedded emissions per tonne using Indian mill data or your own records.",
  ],
  "/aluminum-cn-7604-cbam-calculator": [
    "CN 7604 aluminum CBAM calculator",
    "Calculate embedded emissions for aluminum bars, rods and profiles. The Turkish example shows how 125 tCO₂e over 50 tonnes gives 2.5 tCO₂e per tonne.",
    1,
  ],
  "/india-steel-cbam-emissions-template": [
    "India steel mill CBAM emissions template",
    "Start with Indian steel fasteners. Of 180 tCO₂e, up to 36 can be unverified under our 20% check. Try the broken record to see why 40 fails.",
  ],
  "/cement-fertilizer-cbam-validator": [
    "EU CBAM cement & fertilizer verifier",
    "Check cement (CN 2523) or fertilizer (CN 3102). Compare the mill’s reported intensity with direct, electricity and precursor emissions per tonne.",
    3,
  ],
  "/steel-aluminum-cbam-xml-generator": [
    "Steel & aluminum CBAM XML generator",
    "Turn steel and aluminum installation records into quarterly or annual XML drafts with an audit trail.",
    1,
  ],
  "/cbam-xml-validator": [
    "CBAM XML validator",
    "Import a ClearCBAM XML draft to recheck totals, EORI, CN codes and installation data.",
  ],
  "/pricing": [
    "Pricing",
    "Unlimited free CBAM verification. Export EU Registry XML for $29 once, $99/yr (12 exports), or $149/mo Pro.",
  ],
  "/docs": [
    "How to use ClearCBAM",
    "Prepare your first declaration, request mill data or connect an MCP client.",
  ],
  "/terms": [
    "Terms of use",
    "ClearCBAM is an independent preparation tool by PiStack.",
  ],
  "/privacy": [
    "Privacy",
    "How ClearCBAM processes declarations and supplier records.",
  ],
};
const labels: Record<keyof Row, string> = {
  eori: "Importer EORI",
  period: "Reporting period",
  origin: "Origin country",
  cn: "CN code",
  operator: "Mill operator",
  installation: "Installation ID",
  mass: "Net mass (t)",
  direct: "Direct emissions (tCO₂e)",
  electricity: "Electricity (MWh)",
  gridFactor: "Grid factor (tCO₂e/MWh)",
  fuel: "Fuel (MWh)",
  precursorMass: "Precursor mass (t)",
  precursorEmissions: "Precursor emissions (tCO₂e)",
  defaultEmissions: "Unverified defaults (tCO₂e)",
  see: "Reported SEE (optional)",
  carbonPaid: "Carbon paid (€)",
  proof: "Payment proof reference",
};
function group(title: string, keys: (keyof Row)[]) {
  return `<fieldset><legend>${title}</legend><div class="grid">${keys.map((k) => `<label>${labels[k]}<input name="${k}" autocomplete="off"></label>`).join("")}</div></fieldset>`;
}
const emissions =
  group("Production & emissions", [
    "mass",
    "direct",
    "fuel",
    "electricity",
    "gridFactor",
    "see",
  ]) +
  group("Precursor inputs", [
    "precursorMass",
    "precursorEmissions",
    "defaultEmissions",
  ]);
export function proUpgrade(checkoutUrl: string) {
  return {
    plan: "ClearCBAM Pro",
    price: "$149/mo",
    checkoutUrl,
    deliverables: [
      "Unlimited quarterly and annual CBAM XML draft exports (free tier: verification only)",
      "100 AI mill-sheet extraction attempts/month from supplier PDF text, CSVs and emails",
      "Unlimited single-use private supplier links with locked mill certificates (no supplier login required)",
      "API access for automated ERP and customs workflows (see Docs)",
    ],
  };
}
const priceFeedback = (plan: "pro" | "pack29" | "pass99") => `<details class="price-feedback">
<summary>Need a lower price? Tell us what's fair.</summary>
<form method="post" action="/api/price-feedback">
<input type="hidden" name="plan" value="${plan}"><label>Email<input type="email" name="email" required maxlength="254" autocomplete="email"></label>
<label>What would you pay / quick note?<input name="note" maxlength="500" placeholder="Optional"></label>
<button type="submit">Send feedback</button>
</form><p role="status"></p></details>`;
const packLink = `<a class="primary button" data-upgrade-tier="pack29" href="/checkout/pack29" target="_blank" rel="noopener">Get the $29 Filing Pack ↗</a>`;
const packCopy = "One EU Registry XML declaration export with CSV and audit JSON. No expiry. No auto-renewal.";
const passLink = `<a class="button" data-upgrade-tier="pass99" href="/checkout/pass99" target="_blank" rel="noopener">Get the $99 Annual Pass ↗</a>`;
const passCopy = "12 EU Registry XML declaration exports over 12 months with CSV and audit JSON. Zero auto-renewal.";
function wiseInvoicePanel(contextId: string, open = false) {
  const currencyOptions = BILLING_CURRENCIES.map(
    (ccy) => `<option value="${ccy}">${ccy}</option>`,
  ).join("");
  return `<details class="wise-invoice-panel"${contextId === "pricing" ? ' id="wise"' : ""}${open ? " open" : ""}><summary class="wise-invoice-toggle" data-upgrade-tier="wise_invoice" data-upgrade-cta="wise_invoice_toggle">Need a Wise B2B invoice? Request in EUR, GBP, USD, or CAD</summary>
<form class="wise-invoice-form" data-wise-form="${contextId}">
<p class="wise-helper">We send a Wise invoice payable by SEPA, Faster Payments, ACH, or EFT within 1 business day.</p>
<div class="grid">
<label>Work email<input name="email" type="email" required autocomplete="email" placeholder="compliance@importer.eu"></label>
<label>Company or customs brokerage<input name="company" type="text" required maxlength="120" autocomplete="organization" placeholder="Nordic Fasteners BV"></label>
<label>Plan<select name="plan"><option value="pack29">One-Time CBAM Filing Pack — $29</option><option value="pass99">Annual Importer Pass — $99 (12 exports)</option><option value="pro">ClearCBAM Pro — $149/mo</option><option value="team">Broker / Team — $349/mo</option><option value="enterprise">White-label / Enterprise — custom</option></select></label>
<label>Billing currency<select name="currency" data-wise-currency>${currencyOptions}</select></label>
</div>
<label class="wise-notes">Notes (optional)<textarea name="notes" rows="2" maxlength="1000" placeholder="Monthly declarations, importer EORI count, or PO reference"></textarea></label>
<input type="text" name="website" class="wise-hp" tabindex="-1" autocomplete="off" aria-hidden="true">
<div class="wise-actions"><button type="submit">Send Wise invoice request</button><p class="wise-status" role="status" aria-live="polite"></p></div>
</form></details>`;
}
function editor(start: number, checkout: string) {
  const pro = proUpgrade(checkout);
  const offer = (batch: boolean) => `<h3>One-Time Filing Pack · $29</h3>
<p>${packCopy}</p>${packLink}${batch ? "" : priceFeedback("pack29")}
<h3>Annual Importer Pass · $99</h3>
<p>${passCopy}</p>${passLink}
<h3>${pro.plan} · ${pro.price}</h3>
<p id="${batch ? "batchProContext" : "proContext"}">Prepare batch CSV declarations, collect mill data through supplier portals and get unlimited EU CBAM XML exports.</p>
<a class="button" ${batch ? 'data-ops-upgrade="batch-verify" ' : ""}data-upgrade-tier="pro" data-checkout-link="pro" data-upgrade-cta="post_run_pro" href="${checkout}">Subscribe to Pro ↗</a>${batch ? "" : priceFeedback("pro")}
<details><summary>All Pro features</summary><ul>${pro.deliverables.map((item) => `<li>${item}</li>`).join("")}</ul></details>
${wiseInvoicePanel(batch ? "batch" : "single")}`;
  const labels = [
    "India CN 7318 fasteners",
    "Turkey CN 7604 aluminum",
    "",
    "CN 2523 cement",
    "CN 3102 fertilizer",
  ];
  const presets = start === 3 ? [3, 4] : [0, 1];
  return `<div class="modes" id="modeTabs" hidden><a href="#declaration" aria-current="page">Single / Workbook</a><a href="#batch">Batch CSV (up to 25 rows)</a></div>
<div id="batchPanel" hidden>
<section><div class="bar"><h2>Check up to 25 shipments</h2><a href="/template.csv" download>CSV template ↓</a></div>
<p>Paste copied Excel/Google Sheets rows or upload a CSV to check EORI format, CN codes, and embedded emissions across shipments.</p>
<label>Upload CSV or TSV<input type="file" id="batchFile" accept=".csv,.tsv,text/csv"></label>
<label>Or paste rows from Excel, Google Sheets, or CSV<textarea id="batchText" rows="5" spellcheck="false" placeholder="Paste spreadsheet rows or eori,period,origin,cn,installation,operator,…"></textarea></label>
<button class="primary" id="batchRun">Check shipments</button><p id="batchStatus" role="status"></p></section>
<div id="batchReport" hidden><section id="batchResults"></section>
<section id="batchPro"><p>Open passing rows in Declaration to build EU Registry XML drafts.</p>${offer(true)}</section></div></div>
<div id="singlePanel" inert>
<section class="intake-card" id="intakeCard">
  <div id="import">
    <label class="drop-box" for="file">
      <strong>Drop your shipment file here or choose a file</strong>
      <span>Excel (.xlsx), customs CSV or TSV, supplier PDF mill sheet, XML, or JSON</span>
      <input id="file" type="file" accept=".xlsx,.csv,.tsv,.txt,.json,.xml,.pdf">
    </label>
    <div class="intake-cta-row samples" data-start="${start}">
      <button type="button" id="tryPrimarySample" data-i="${presets[0]}">Try sample shipment (${labels[presets[0]]})</button>
      <button type="button" id="upload" aria-controls="import" aria-expanded="true" hidden>Import another shipment</button>
    </div>
    <details class="paste-drawer" id="pasteDrawer">
      <summary>Paste rows from Excel, Google Sheets, supplier email, or try other samples</summary>
      <label>Paste spreadsheet rows, CSV, XML, JSON, or supplier mill figures<textarea rows="4" id="raw" placeholder="Paste copied Excel/Sheets rows, CSV, XML, or supplier mill email text…"></textarea></label>
      <div class="grid">
        <label>Number format<select id="intakeLocale"><option value="auto">Auto-detect</option><option value="eu">European (1.250,50)</option><option value="en">English (1,250.50)</option></select></label>
        <label style="display:flex;align-items:center;gap:8px;margin-top:24px;"><input type="checkbox" id="ai"> Extract from unstructured supplier text</label>
      </div>
      <div class="intake-paste-actions">
        <button type="button" class="primary" id="parse">Check records</button>
        <button type="button" data-i="${presets[1]}">Sample · ${labels[presets[1]]}</button>
        <button type="button" data-i="2">Sample · Over 20% default limit</button>
        <a class="button" href="#batch">Batch CSV (25 rows)</a>
        <a href="/template.csv" download>CSV template</a>
      </div>
    </details>
    <p id="issue" role="status"></p>
    <div id="intakeSummary" hidden></div>
  </div>
</section>
<div class="layout" id="workspaceLayout" hidden><section><div class="bar"><h2>Shipment details</h2></div>
<div id="pages"></div><form id="declarationForm">${group("Importer & goods", ["eori", "period", "cn", "origin"])}<details><summary class="declaration-more">Installation, emissions &amp; carbon price fields</summary>${group("Installation", ["operator", "installation"])}${emissions}${group("Carbon price", ["carbonPaid", "proof"])}</details></form></section>
<aside><section class="report"><div class="bar"><h2>Verification</h2><div class="bar-tools"><button type="button" id="openAdvisor" class="advisor-trigger" aria-expanded="false" aria-controls="advisorDrawer">Ask CBAM Advisor</button><span id="status" role="status">Checking…</span></div></div><div id="result"></div><div id="financeCard" hidden></div>
<div class="actions"><button id="ownData" class="primary" hidden>Import my shipment</button><button class="primary" id="export" disabled>Prepare Filing Bundle <span>↓</span></button><button type="button" id="chaseBtn" class="secondary-action" hidden>Draft supplier follow-up</button><div id="chaseBox" hidden></div><div id="files"></div><small id="quota"></small></div>
<div id="pro" hidden>${offer(false)}</div></section>
<section id="supplier"><h2>Request missing mill figures</h2><p>Send a private single-use link to the non-EU mill. No supplier login required.</p><button id="invite">Create private supplier link <span>↗</span></button><div id="link"></div><div id="certs"></div></section></aside></div>
<aside id="advisorDrawer" class="advisor-drawer" hidden></aside></div>`;
}
const specimenCard = `<aside class="specimen" aria-label="EU CBAM Definitive-Phase Mill Emissions Specimen">
<div class="specimen-bar"><span class="specimen-code">CUSTOMS DOSSIER · REG. (EU) 2023/956</span><span class="specimen-stamp">CBAM-18 FLAGGED</span></div>
<div class="specimen-body">
<div class="spec-meta-row"><span>EORI <code>NL123456789</code> · <code>2026-Q4</code></span><span>CN <code>73181588</code> · Origin <code>IN</code></span></div>
<div class="spec-item spec-ok">
<div class="spec-head"><span class="spec-title">Deccan Fasteners · IN-PN-042 (100 t)</span><span class="spec-tag tag-brass">1.800 tCO₂e/t SEE</span></div>
<p>120 t direct + 20 t electricity (40 MWh × 0.5) + 40 t precursor = <strong>180 tCO₂e</strong> embedded.</p>
</div>
<div class="spec-item spec-defect">
<div class="spec-head"><span class="spec-title">Unverified Precursor Defaults</span><span class="spec-tag tag-crimson">CBAM-DEF-20PCT</span></div>
<p><del>40 tCO₂e default estimate (22.2%)</del> exceeds the <strong>20% cap (36 tCO₂e max)</strong> — requires locked EN 10204 / mill actuals before filing.</p>
</div>
</div>
<div class="specimen-foot"><span>22 Shipment Checks</span><span>Private Single-Use Supplier Lock</span></div>
</aside>`;
const disclaimer =
  'The 20% estimate flag is a ClearCBAM review policy for 2026–27. XML follows the ClearCBAM draft format. Confirm applicable reporting rules, product exclusions and filing requirements with the <a href="https://taxation-customs.ec.europa.eu/carbon-border-adjustment-mechanism/cbam-legislation-and-guidance_en">European Commission</a>.';
export function page(
  p: string,
  checkout: string,
  mill?: Partial<Row>,
  live = false,
  wiseOpen = false,
) {
  const [title, desc] = routes[p] || [
    "Supplier mill data",
    "Enter production data for this installation. Submission locks your record for the importer.",
  ];
  const info: Record<string, string> = {
    "/b2b-customs-api": `<div class="grid licensing">
<section><h2>One-Time Filing Pack</h2><p>${packCopy}</p>${packLink}
<h2>ClearCBAM Pro</h2><h3>$149/mo</h3><p>Self-serve access for your own workspace. Compile unlimited XML drafts, create supplier links and use 100 AI extraction attempts per month.</p>
<a class="button" data-upgrade-cta="broker-pro" href="${checkout}">Get Pro with Polar ↗</a>${priceFeedback("pro")}</section>
<section><h2>Customs Broker / ERP White-Label License</h2><h3>Free 50-declaration pilot</h3><p>Test your client workflow under your brand. Email your monthly volume and integration needs for a licensing quote.</p>
<a class="button" href="mailto:hello@pistacks.com?subject=ClearCBAM%2050-declaration%20pilot">Request pilot · hello@pistacks.com ↗</a></section></div>
<article class="integration"><h2>Verify shipments in one REST call</h2>
<p>Send CSV with headers or a JSON array of up to 25 rows. Each result includes the row number, CN code, intensity and findings from 22 checks. The total includes flagged rows.</p>
<pre>curl https://clearcbam.pistacks.com/api/v1/batch-verify -H 'Content-Type: text/csv' --data-binary @template.csv</pre>
<a href="/template.csv" download>Download template</a> · <a href="/#batch">Try Batch CSV</a>
<h2>Compile XML through MCP</h2><p>Connect to <code>https://clearcbam.pistacks.com/mcp</code> and call <code>verify_and_compile_cbam_declaration</code> once with a shipment record. Review findings or retrieve a passing XML draft. <a href="/docs">Read the integration guide</a>.</p>
<h2>Collect missing data from the mill</h2><p>Generate a single-use private supplier link in the verifier. Non-EU operators enter production figures without a login. Submission locks the record for importer review.</p></article>`,
    "/pricing": `<div class="grid pricing-grid"><section class="pricing-highlight"><h2>One-Time CBAM Filing Pack</h2><h3>$29</h3><p>${packCopy}</p>${packLink}${priceFeedback("pack29")}</section>
<section><h2>Annual Importer Pass</h2><h3>$99 <span class="price-sub">one-time · 12 months</span></h3><p>${passCopy}</p>${passLink}</section>
<section><h2>ClearCBAM Pro</h2><h3>$149 / month</h3><p>Unlimited XML declaration exports and 100 AI attempts per month in this browser workspace.</p>${checkout ? `<a class="button" data-upgrade-tier="pro" data-checkout-link="pro" data-upgrade-cta="pricing" href="${checkout}">Subscribe with Polar ↗</a>${priceFeedback("pro")}` : "<p>Polar checkout is unavailable. Request a Wise B2B invoice below.</p>"}<p>Already paid? Validate your Polar license for 24 hours of access in this browser.</p><label>Pro license key<input id="key" type="password" autocomplete="off" placeholder="CBAM…"></label><button id="activate">Validate license</button><p id="activation" role="status"></p></section>
<section><h2>Free</h2><h3>$0</h3><p>Unlimited 22-rule verification, diagnostics, CN code lookup, on-screen summary preview, supplier links and 2 AI attempts/month. Downloadable EU Registry XML requires a paid plan.</p><a class="button" href="/">Open verifier</a></section></div>
<section><h2>Restore a Filing Pack or Annual Pass</h2><p>Already paid for a $29 pack or $99 annual pass? Enter your Polar checkout or order ID to unlock your credits in this browser.</p><label>Polar checkout or order ID<input type="password" id="receipt" autocomplete="off"></label><button id="recover">Restore credits</button><p role="status" id="restored"></p></section>
<section>${wiseInvoicePanel("pricing", wiseOpen)}</section>`,
    "/docs": `<article><h2>Import a declaration</h2><p>Start with a sample or <a href="/template.csv">download the CSV template</a>. Use the same keys for JSON or one key: value per line. Group up to 100 records by EORI, reporting period and quantity unit. Choose Import data to open a file or paste text. Review extracted fields before exporting.</p><h2>Check the calculation</h2><p>Add direct tCO₂e, electricity MWh × grid factor and precursor tCO₂e. Divide by net tonnes (MWh for electricity). Reported SEE may differ by up to 0.001. Fuel is contextual. Supply direct emissions separately. Defaults are a subset of precursor emissions. Enter net carbon paid in EUR and reference supporting proof. No deduction is calculated.</p><p>This gross calculation includes indirect emissions even where only direct emissions count for surrender. EORI checks cover format, not registration. CN codes use the Commission’s February 2026 benchmark workbook plus electricity. Check product-specific exclusions separately.</p><h2>Collect mill data</h2><p>Generate a single-use link valid for seven days. Share it privately with the operator. Refresh this browser to load submitted records from Supplier portal. Anyone with the link can submit.</p><h2>Connect an MCP client</h2><p>Connect your MCP client to <code>https://clearcbam.pistacks.com/mcp</code>. Call <code>lookup_cbam_cn_code_rules</code> with cn or <code>verify_and_compile_cbam_declaration</code> with a template row. Sample exports are free. For your own data, use a Filing Pack or Annual Pass in the browser, or Pro for MCP exports. For Pro, send the Polar license as a Bearer token.</p></article>`,
    "/privacy":
      '<article><h2>Workspace data</h2><p>A browser cookie controls your workspace. Clearing it loses access. Verification and spreadsheet parsing run on Cloudflare edge infrastructure. Optional text extraction and the CBAM Filing Advisor store conversation transcripts, declaration snapshots, and proposal audit entries in isolated per-workspace storage so you can resume across reloads. Use "New thread" in the advisor to clear chat history independently of your declaration. Expired unused supplier links are cleared on subsequent invitations. Locked records persist until deletion is requested.</p><p>Polar processes checkout and validates license keys. We do not store the raw key. Sentry receives redacted diagnostics (request headers, cookies, EORI values, proof references, and chat messages are scrubbed) and PiStack counts page views, tool runs, failed rule IDs and messages, upgrade clicks and subscription activations. These counts exclude mill records and workspace references. Separately, PiStack retains real declaration inputs and results for up to 30 days to check accuracy and troubleshoot issues. If you send price feedback, we share your email and note with PiStack for follow-up. Avoid personal data and use references for evidence. For deletion requests contact the <a href="https://github.com/nsangwan">maintainer</a> privately.</p></article>',
    "/terms":
      "<article><h2>Review before filing</h2><p>Use only records you are authorized to process. You remain responsible for evidence, classification, accredited verification and registry submission. We provide arithmetic checks and draft files without a guarantee of acceptance. Pro renews monthly at $149 through Polar until canceled. Manage cancellation in the Polar customer portal.</p></article>",
  };
  const diagnostic = !mill && !info[p];
  const heroHeading =
    p === "/"
      ? "Check imported shipments for EU carbon border errors before filing."
      : title;
  const guidance =
    diagnostic && p === "/india-steel-cbam-emissions-template"
      ? '<p class="checks"><a href="/template.csv">Download the steel mill CSV template ↓</a></p>'
      : "";
  const related = diagnostic
    ? `<div class="related">${Object.keys(routes)
        .filter((path) => path !== p && path !== "/" && !info[path])
        .map((path) => `<a href="${path}">${routes[path][0]}</a>`)
        .join("")}</div>`
    : "";
  const checkoutBanner = mill
    ? ""
    : `<section id="checkout-success-banner" role="status" aria-live="polite" hidden><div><strong>Check your ClearCBAM access</strong><p id="checkout-status"></p><p>If you bought a $29 Filing Pack or $99 Annual Pass, <a href="/pricing#receipt">restore your credits with your Polar checkout or order ID on Pricing</a>. If you subscribed to Pro, check your Polar receipt email for your license key (<code>CBAM…</code>) and <a href="/pricing#key">validate it on Pricing</a>.</p></div><button type="button" id="checkout-success-dismiss">Dismiss</button></section><section id="checkout-canceled-banner" role="status" aria-live="polite" hidden><div><strong>Checkout canceled — nothing was charged</strong><p>Retry the <a href="/checkout/pack29">$29 Filing Pack</a>, request a <a href="/pricing?wise=pack29#wise">Wise B2B invoice</a> or send feedback to Nitin.</p><div class="cancel-reasons"><button type="button" data-cancel-reason="Price is too high for my volume">Price too high</button><button type="button" data-cancel-reason="Need a Wise B2B invoice instead">Need an invoice</button><button type="button" data-cancel-reason="Still testing with sample data">Still testing</button><button type="button" data-cancel-reason="Missing a CBAM field or feature">Missing a feature</button></div><form id="cancel-feedback-form" method="post" action="/api/price-feedback"><label>Plan<select name="plan" required><option value="">Select plan</option><option value="pack29">$29 Filing Pack</option><option value="pass99">$99 Annual Pass</option><option value="pro">Pro</option></select></label><label>Email<input type="email" name="email" required maxlength="254" autocomplete="email" placeholder="you@importer.eu"></label><label>What would make this work?<input name="note" maxlength="500" placeholder="Optional note or target price"></label><button type="submit">Send quick feedback</button></form><p id="cancel-feedback-status" role="status"></p></div><button type="button" id="checkout-canceled-dismiss">Dismiss</button></section>`;
  const content = mill
    ? `<section><h2 id="mill"></h2><form>${emissions}<button class="primary">Verify & lock certificate</button><p id="message" role="status"></p></form><p>Verified with ClearCBAM by PiStack</p></section>`
    : (info[p] ?? editor(routes[p][2] ?? 0, checkout));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | ClearCBAM by PiStack</title><meta name="description" content="${desc}">${mill ? '<meta name="robots" content="noindex">' : '<link rel="canonical" href="https://clearcbam.pistacks.com' + p + '">' + (live ? '<script defer src="/metrics.js?v=3"></script><script defer src="https://ops.pistacks.com/beacon.js" data-app="clearcbam"></script>' : "")}<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/style.css?v=9"><script defer src="/app.js?v=2026122701"></script></head>
<body data-checkout="/checkout/pack29" data-record="${encodeURIComponent(JSON.stringify(mill || samples))}"><header class="site-header"><nav><a class="brand" href="/"><img src="/logo.png" alt=""><span class="brand-copy"><span class="brand-name">ClearCBAM</span><span class="brand-sub">EU Carbon Border Check</span></span></a><a href="/">Check shipment</a><a href="/b2b-customs-api">Broker API</a><a href="/docs">Docs</a><a href="/pricing">Pricing</a></nav></header><main class="${mill || info[p] ? "short" : ""}">${checkoutBanner}<div class="hero"><div><p class="eyebrow">${p === "/" ? "Steel · Aluminum · Cement · Fertilizer · Electricity" : title}</p><h1>${heroHeading}</h1><p>${desc}</p>${guidance}</div></div>
${content}<footer><b>ClearCBAM by <a href="https://hub.pistacks.com">PiStack</a></b><a href="/pricing">Pricing</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/docs">Docs</a><details class="footer-more"><summary>Commodity calculators, scope &amp; data handling</summary>${related}<p class="note">${disclaimer}</p><span>Run inputs and outputs may be retained for up to 30 days for accuracy and troubleshooting, with payment details scrubbed.</span></details></footer></body></html>`;
}
