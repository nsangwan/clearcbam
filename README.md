# ClearCBAM

[Interactive verifier](https://clearcbam.pistacks.com) · [Instructions](https://clearcbam.pistacks.com/docs) · [CSV template](public/template.csv)

PiStack Bet 25. A Cloudflare Worker for CBAM data collection and arithmetic review. Start with either sample or import up to 100 rows. Optional Workers AI handles unstructured mill text when rule-based extraction fails. Review all extracted fields before export.

## Scope

- The 22 checks cover identifiers, period, commodity coverage, inputs, estimate share, proof references and intensity. They do not authenticate EORI, establish product scope, verify evidence or replace accredited verification.
- Source for the CN allowlist is the European Commission’s [February 2026 benchmark workbook](https://taxation-customs.ec.europa.eu/document/download/9877523c-2a02-4926-a211-aefae7cf6d0d_en?filename=CBAM%20Benchmarks_20260206.xlsx), sheet 3, unique numeric column A entries plus electricity. Review ex codes and composition exclusions. Category labels are indicative.
- The 20% test for 2026–27 is an internal review rule inspired by [transitional Article 5](https://eur-lex.europa.eu/eli/reg_impl/2023/1773/oj/eng). Consult [definitive methodology](https://eur-lex.europa.eu/eli/reg_impl/2025/2547/oj/eng) and [current defaults](https://taxation-customs.ec.europa.eu/carbon-border-adjustment-mechanism/cbam-legislation-and-guidance_en).
- Gross intensity includes indirect electricity and aggregate precursor emissions. An entered payment requires a proof reference. No net certificate liability or deduction is calculated.
- QReport is a quarterly working paper. CBAMDeclaration is an annual draft. The XML validator accepts canonical ClearCBAM drafts only. No EU XSD validation, official filing or assurance of Registry acceptance.

## Development

Use Node 22.15.0. Run npm ci, npm run types, npm run typecheck, npm test and npm run dev. The local preview uses port 5106. AI calls may incur charges. Tests use workerd with remote bindings disabled. Deploy with npx wrangler deploy.

## Operations

Browser workspace IDs derive from a random HttpOnly cookie. Protect that cookie. Losing it loses access to previous supplier submissions. Single-use HMAC links expire in seven days. A successful submission is immutable through the portal. Latest 100 locked certificates appear in the importer workspace. Anonymous quotas apply per cookie or MCP client IP, and do not establish user identity. Each AI attempt reserves 8192 tokens for at most 5000 input bytes plus prompt and 1024 output tokens. Monthly budgets reset in UTC.

The default checkout offers a $29 One-Time Filing Pack. The $99 Annual Importer Pass includes 12 exports over 12 months. Pro checkout passes a workspace reference to Polar. Configure a single Polar endpoint at https://clearcbam.pistacks.com/api/webhooks/polar for benefit_grant.created, benefit_grant.updated, benefit_grant.cycled, benefit_grant.revoked, subscription.cycled, subscription.paused, subscription.resumed, subscription.created, subscription.active, subscription.updated, subscription.canceled, subscription.uncanceled, subscription.past_due, subscription.revoked, order.created, order.paid and order.refunded. Match its signing secret with `npx wrangler secret put POLAR_WEBHOOK_SECRET` and confirm `POLAR_PRODUCT_PRO` matches the monthly checkout. Missing credentials or invalid signatures return 401. The subscription period controls workspace access. A linked full refund revokes access, while standalone orders are tracked for license activation. PolarLedger holds authoritative event order and POLAR_EVENTS stores 30-day diagnostic receipts without customer payloads. The Pro benefit `cfa18e50-f46a-4092-a4e5-80e40c54fc00` must issue CBAM-prefixed keys. Replay existing grant and billing events including refunds and revocations before relying on existing keys. Unlinked keys fail closed. Browser activation lasts at most 24 hours and rechecks the ledger on use. Send a Bearer license to POST /api/v1/entitlement, /api/export, /api/extract or /mcp. Anonymous MCP IP quotas cannot inherit paid workspace access. GET /checkout/pro and /api/checkout/pro redirect directly to Polar. See [discovery](https://clearcbam.pistacks.com/.well-known/mcp.json) for tool schemas.

Use the manual publish-mcp workflow after incrementing the registry version for future releases.
