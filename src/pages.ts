import { samples, type Row } from "./verifier";
export const routes: Record<string, string[]> = {
  "/": [
    "CBAM emissions verifier",
    "Check embedded emissions against 22 rules, collect mill data and export draft XML.",
  ],
  "/cn-7318-fasteners-cbam-calculator": [
    "CN 7318 fasteners CBAM calculator",
    "Check imported steel bolts, screws and nuts. Calculate embedded emissions per tonne using Indian mill data or your own records.",
  ],
  "/steel-aluminum-cbam-xml-generator": [
    "Steel & aluminum CBAM XML generator",
    "Turn steel and aluminum installation records into quarterly or annual XML drafts with an audit trail.",
  ],
  "/cbam-xml-validator": [
    "CBAM XML validator",
    "Import a ClearCBAM XML draft to recheck totals, EORI, CN codes and installation data.",
  ],
  "/pricing": [
    "Pricing",
    "Two free declaration exports each month. Upgrade for unlimited exports.",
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
function editor() {
  return `<div class="samples"><b>Try a sample</b><button data-i="0">India · Steel fasteners</button><button data-i="1">Turkey · Aluminum profiles</button><button data-i="2">Invalid declaration</button></div>
<div class="layout"><section><div class="bar"><h2>Declaration</h2><button id="upload"><svg viewBox="0 0 24 24" width="17" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/></svg>Import data</button></div>
<div id="import" hidden><label>CSV, JSON, ClearCBAM XML or mill text<textarea rows="6" id="raw"></textarea></label><input id="file" type="file" accept=".csv,.txt,.json,.xml"><label><input type="checkbox" id="ai"> Use Workers AI if parsing fails</label><button id="parse">Load records</button> <a href="/template.csv">CSV template</a><p id="issue"></p></div>
<div id="pages"></div><form>${group("Importer & goods", ["eori", "period", "cn", "origin"])}${group("Installation", ["operator", "installation"])}${emissions}${group("Carbon price", ["carbonPaid", "proof"])}</form></section>
<aside><section class="report"><div class="bar"><h2>Verification</h2><span id="status" role="status">Checking…</span></div><div id="result"></div>
<div class="actions"><button class="primary" id="export">Compile XML <span>↓</span></button><div id="files"></div><small id="quota"></small></div></section>
<section id="supplier"><h2>Supplier portal</h2><p>Request production data directly from this mill. No supplier account required.</p><button id="invite">Generate supplier link <span>↗</span></button><div id="link"></div><div id="certs"></div></section></aside></div>`;
}
const disclaimer =
  'The 20% estimate flag is a ClearCBAM review policy for 2026–27. XML follows the ClearCBAM draft format. Confirm applicable reporting rules, product exclusions and filing requirements with the <a href="https://taxation-customs.ec.europa.eu/carbon-border-adjustment-mechanism/cbam-legislation-and-guidance_en">European Commission</a>.';
export function page(
  p: string,
  checkout: string,
  mill?: Partial<Row>,
  live = false,
) {
  const [title, desc] = routes[p] || [
    "Supplier mill data",
    "Enter production data for this installation. Submission locks your record for the importer.",
  ];
  const info: Record<string, string> = {
    "/pricing": `<div class="grid"><section><h2>Free</h2><h3>$0</h3><p>2 declaration exports per month, unlimited manual checks, supplier links and 2 AI attempts.</p><a class="button" href="/">Open verifier</a></section><section><h2>ClearCBAM Pro</h2><h3>$149 / month</h3><p>Unlimited declaration exports and 100 AI attempts per month in this browser workspace.</p><a class="primary button" href="${checkout}">Subscribe with Polar ↗</a><p>Already paid? Validate your Polar license for 24 hours of access in this browser.</p><label>Pro license key<input id="key" type="password" autocomplete="off" placeholder="CBAM…"></label><button id="activate">Validate license</button><p id="activation" role="status"></p></section></div>`,
    "/docs": `<article><h2>Import a declaration</h2><p>Start with a sample or <a href="/template.csv">download the CSV template</a>. Use the same keys for JSON or one key: value per line. Group up to 100 records by EORI, reporting period and quantity unit. Choose Import data to open a file or paste text. Review extracted fields before exporting.</p><h2>Check the calculation</h2><p>Add direct tCO₂e, electricity MWh × grid factor and precursor tCO₂e. Divide by net tonnes (MWh for electricity). Reported SEE may differ by up to 0.001. Fuel is contextual. Supply direct emissions separately. Defaults are a subset of precursor emissions. Enter net carbon paid in EUR and reference supporting proof. No deduction is calculated.</p><p>This gross calculation includes indirect emissions even where only direct emissions count for surrender. EORI checks cover format, not registration. CN codes use the Commission’s February 2026 benchmark workbook plus electricity. Check product-specific exclusions separately.</p><h2>Collect mill data</h2><p>Generate a single-use link valid for seven days. Share it privately with the operator. Refresh this browser to load submitted records from Supplier portal. Anyone with the link can submit.</p><h2>Connect an MCP client</h2><p>Use Streamable HTTP at <code>https://cbam.preps.in/mcp</code>. Call <code>lookup_cbam_cn_code_rules</code> with cn or <code>verify_and_compile_cbam_declaration</code> with a template row. Anonymous MCP exports share an IP quota. For Pro, send the Polar license as a Bearer token.</p></article>`,
    "/privacy":
      '<article><h2>Workspace data</h2><p>A browser cookie controls your workspace. Clearing it loses access. Verification sends records to Cloudflare Workers. Optional AI sends text to Workers AI. We store supplier invitations, certificates, usage and subscription status in Cloudflare SQLite Durable Objects. Expired unused links are cleared on subsequent invitations. Locked records persist until deletion is requested.</p><p>Polar processes checkout and validates license keys. We do not store the raw key. Sentry receives diagnostics and PiStack collects page analytics. Avoid personal data and use references for evidence. For deletion requests contact the <a href="https://github.com/nsangwan">maintainer</a> privately.</p></article>',
    "/terms":
      "<article><h2>Review before filing</h2><p>Use only records you are authorized to process. You remain responsible for evidence, classification, accredited verification and registry submission. We provide arithmetic checks and draft files without a guarantee of acceptance. Pro renews monthly at $149 through Polar until canceled. Manage cancellation in the Polar customer portal.</p></article>",
  };
  const content = mill
    ? `<section><h2 id="mill"></h2><form>${emissions}<button class="primary">Verify & lock certificate</button><p id="message" role="status"></p></form><p>Verified with ClearCBAM by PiStack</p></section>`
    : (info[p] ?? editor());
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | ClearCBAM by PiStack</title><meta name="description" content="${desc}">${mill ? '<meta name="robots" content="noindex">' : '<link rel="canonical" href="https://cbam.preps.in' + p + '">' + (live ? '<script defer src="/metrics.js"></script><script defer src="https://ops.preps.in/beacon.js" data-app="clearcbam"></script>' : "")}<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/style.css"><script defer src="/app.js"></script></head>
<body data-record="${encodeURIComponent(JSON.stringify(mill || samples))}"><header><nav><a class="brand" href="/"><img src="/logo.png" alt="">ClearCBAM</a><a href="/">Verifier</a><a href="/docs">Docs</a><a href="/pricing">Pricing</a><a class="upgrade" href="/pricing">Get Pro ↗</a></nav></header><main class="${mill || info[p] ? "short" : ""}"><div class="hero"><div><h1>${title}</h1><p>${desc}</p></div><img src="/mill.svg" alt=""></div>${content}<p class="note">${disclaimer}</p></main><footer><b>ClearCBAM by PiStack</b><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/docs">MCP docs</a></footer></body></html>`;
}
