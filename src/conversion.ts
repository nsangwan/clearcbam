import type { OpsContext, OpsPayload } from "./index";

export const BILLING_CURRENCIES = ["EUR", "GBP", "USD", "CAD"] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

const INTENT_MAX_BYTES = 4 * 1024;
const LEAD_MAX_BYTES = 16 * 1024;
const ALLOWED_PLANS = ["pack29", "pass99", "pro", "team", "enterprise"] as const;
type LeadPlan = (typeof ALLOWED_PLANS)[number];

const PLAN_LABELS: Record<LeadPlan, string> = {
  pack29: "One-Time CBAM Filing Pack ($29)",
  pass99: "Annual Importer Pass ($99 — 12 exports / 12 months)",
  pro: "ClearCBAM Pro ($149/mo)",
  team: "ClearCBAM Broker / Team ($349/mo)",
  enterprise: "ClearCBAM White-Label / Enterprise (custom)",
};

const SINGLE_LINE_RE = /^[^\p{Cc}\p{Zl}\p{Zp}]+$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NOTES_RE = /^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/;
const SLUG_RE = /^[a-zA-Z0-9_-]+$/;

export function validatePolarCheckoutUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "buy.polar.sh" ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname.length <= 1
    ) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

export function buildWorkspaceCheckoutUrl(
  env: Env,
  workspace?: string,
  tier: boolean | "pro" | "pack29" | "pass99" = false,
): string | null {
  const plan = tier === true ? "pack29" : tier === false ? "pro" : tier;
  const urlKey =
    plan === "pack29"
      ? "POLAR_PACK29_URL"
      : plan === "pass99"
        ? "POLAR_PASS99_URL"
        : "POLAR_CHECKOUT_URL";
  const validated = validatePolarCheckoutUrl(Reflect.get(env, urlKey));
  if (!validated) return null;
  if (plan !== "pro") {
    const productKey =
      plan === "pack29" ? "POLAR_PACK29_PRODUCT_ID" : "POLAR_PASS99_PRODUCT_ID";
    const otherProductKey =
      plan === "pack29" ? "POLAR_PASS99_PRODUCT_ID" : "POLAR_PACK29_PRODUCT_ID";
    const otherUrlKey =
      plan === "pack29" ? "POLAR_PASS99_URL" : "POLAR_PACK29_URL";
    const product = Reflect.get(env, productKey)?.trim();
    const otherProduct = Reflect.get(env, otherProductKey)?.trim();
    const pro = validatePolarCheckoutUrl(env.POLAR_CHECKOUT_URL);
    const other = validatePolarCheckoutUrl(Reflect.get(env, otherUrlKey));
    const path = new URL(validated).pathname;
    const norm = (u: string) => new URL(u).pathname.replace(/\/$/, "");
    if (
      !product ||
      product === env.POLAR_PRODUCT_PRO ||
      (otherProduct && product === otherProduct) ||
      !/^\/[A-Za-z0-9_-]+\/?$/.test(path) ||
      (pro && norm(validated) === norm(pro)) ||
      (other && norm(validated) === norm(other))
    )
      return null;
  }
  if (!workspace) return validated;
  const url = new URL(validated);
  url.searchParams.set("reference_id", workspace);
  return url.href;
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  if (xff) return xff;
  return "unknown";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCurrency(value: unknown): BillingCurrency | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  return (BILLING_CURRENCIES as readonly string[]).includes(upper)
    ? (upper as BillingCurrency)
    : null;
}

function parsePlan(value: unknown): LeadPlan | null {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  return (ALLOWED_PLANS as readonly string[]).includes(lower)
    ? (lower as LeadPlan)
    : null;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function conversionJson(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function checkRateLimit(
  env: Env,
  bucketName: string,
  key: string,
  maxRequests: number,
  windowMs: number,
): Promise<boolean> {
  const stub = env.CBAM_DO.getByName(`rl:${bucketName}:${key}`);
  return stub.rateLimit(bucketName, maxRequests, windowMs);
}

export function handleConfigRequest(request: Request, env: Env, checkout: string): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return conversionJson(
      { ok: false, error: "Use GET for /api/v1/config." },
      405,
    );
  }
  const checkoutUrl = validatePolarCheckoutUrl(env.POLAR_CHECKOUT_URL)
    ? checkout
    : null;
  const pack29Url = new URL("/checkout/pack29", checkout).href;
  const pass99Url = new URL("/checkout/pass99", checkout).href;
  return conversionJson(
    {
      ok: true,
      checkoutUrl: pack29Url,
      checkout: {
        pack29: pack29Url,
        pass99: pass99Url,
        pro: checkoutUrl,
      },
      plans: {
        pack29: {
          plan: "One-Time CBAM Filing Pack",
          priceUsd: 29,
          exports: 1,
          autoRenew: false,
          checkoutUrl: pack29Url,
        },
        pass99: {
          plan: "Annual Importer Pass",
          priceUsd: 99,
          exports: 12,
          expiresDays: 365,
          autoRenew: false,
          checkoutUrl: pass99Url,
        },
        pro: {
          plan: "ClearCBAM Pro",
          monthlyUsd: 149,
          exports: "unlimited",
          autoRenew: true,
          checkoutUrl,
        },
      },
      currencies: [...BILLING_CURRENCIES],
      billing: {
        monthlyUsd: 149,
        currencies: [...BILLING_CURRENCIES],
        wiseInvoiceAvailable: true,
      },
    },
    200,
  );
}

export async function handleIntentRequest(
  request: Request,
  env: Env,
  raw: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return conversionJson(
      { ok: false, error: "Use POST for /api/v1/intent." },
      405,
    );
  }

  const allowed = await checkRateLimit(
    env,
    "intent_ip",
    getClientIp(request),
    30,
    60_000,
  );
  if (!allowed) {
    return conversionJson(
      { ok: false, error: "Too many requests. Wait a moment and try again." },
      429,
    );
  }

  if (new TextEncoder().encode(raw).byteLength > INTENT_MAX_BYTES) {
    return conversionJson(
      { ok: false, error: "Request body exceeds 4 KB limit." },
      413,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return conversionJson({ ok: false, error: "Send valid JSON." }, 400);
  }

  if (!isPlainObject(parsed)) {
    return conversionJson(
      { ok: false, error: "Send a JSON object payload." },
      422,
    );
  }

  const allowedKeys = new Set(["action", "tier", "source", "currency", "route"]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) {
      return conversionJson(
        { ok: false, error: `Unsupported field: ${key}.` },
        422,
      );
    }
  }

  if (parsed.action !== "upgrade_click") {
    return conversionJson(
      { ok: false, error: 'Field "action" must be "upgrade_click".' },
      422,
    );
  }

  if (parsed.tier !== undefined) {
    if (typeof parsed.tier !== "string") {
      return conversionJson({ ok: false, error: "Invalid tier." }, 422);
    }
    const trimmed = parsed.tier.trim();
    if (!trimmed || trimmed.length > 40 || !SLUG_RE.test(trimmed)) {
      return conversionJson({ ok: false, error: "Invalid tier." }, 422);
    }
  }

  if (parsed.source !== undefined) {
    if (typeof parsed.source !== "string") {
      return conversionJson({ ok: false, error: "Invalid source." }, 422);
    }
    const trimmed = parsed.source.trim();
    if (!trimmed || trimmed.length > 80 || !SINGLE_LINE_RE.test(trimmed)) {
      return conversionJson({ ok: false, error: "Invalid source." }, 422);
    }
  }

  if (parsed.currency !== undefined) {
    const parsedCurrency = parseCurrency(parsed.currency);
    if (!parsedCurrency) {
      return conversionJson(
        {
          ok: false,
          error: `Currency must be one of: ${BILLING_CURRENCIES.join(", ")}.`,
        },
        422,
      );
    }
  }

  if (parsed.route !== undefined) {
    if (typeof parsed.route !== "string") {
      return conversionJson({ ok: false, error: "Invalid route." }, 422);
    }
    const trimmed = parsed.route.trim();
    if (
      !trimmed.startsWith("/") ||
      trimmed.length > 120 ||
      !SINGLE_LINE_RE.test(trimmed)
    ) {
      return conversionJson({ ok: false, error: "Invalid route." }, 422);
    }
  }

  // Cached clients still submit pricing interactions. Only a checkout
  // navigation can establish user activation and count as an upgrade.
  return conversionJson(
    {
      ok: true,
      action: "upgrade_click",
      recorded: false,
    },
    200,
  );
}

export async function handleLeadRequest(
  request: Request,
  env: Env,
  raw: string,
  ctx: OpsContext,
  emit: (ctx: OpsContext, payload: OpsPayload) => void,
): Promise<Response> {
  if (request.method !== "POST") {
    return conversionJson(
      { ok: false, error: "Use POST to request an invoice." },
      405,
    );
  }

  const contentType = request.headers
    .get("Content-Type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return conversionJson({ ok: false, error: "Send a JSON request." }, 415);
  }

  const ipAllowed = await checkRateLimit(
    env,
    "lead_ip",
    getClientIp(request),
    5,
    60_000,
  );
  if (!ipAllowed) {
    return conversionJson(
      {
        ok: false,
        error:
          "Too many requests. Wait one minute or email nitin@pistacks.com.",
      },
      429,
    );
  }

  if (new TextEncoder().encode(raw).byteLength > LEAD_MAX_BYTES) {
    return conversionJson(
      { ok: false, error: "Shorten your request to 16 KB or less." },
      413,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return conversionJson({ ok: false, error: "Send valid JSON." }, 400);
  }

  if (!isPlainObject(parsed)) {
    return conversionJson(
      { ok: false, error: "Send a JSON object payload." },
      422,
    );
  }

  // Silent honeypot sink: bots filling hidden website/honeypot fields get HTTP 200 with zero side effects.
  const honeypotValue =
    typeof parsed.website === "string" && parsed.website.trim().length > 0
      ? parsed.website.trim()
      : typeof parsed.honeypot === "string" && parsed.honeypot.trim().length > 0
        ? parsed.honeypot.trim()
        : "";
  if (honeypotValue) {
    const fakeRef =
      "ref_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
    return conversionJson(
      {
        ok: true,
        referenceId: fakeRef,
        delivered: false,
        nextSteps: `Invoice request received (${fakeRef}). Expect a reply from ClearCBAM within 1 business day.`,
      },
      200,
    );
  }

  const allowedKeys = new Set([
    "email",
    "company",
    "plan",
    "tier",
    "currency",
    "notes",
    "website",
    "honeypot",
  ]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) {
      return conversionJson(
        { ok: false, error: `Unsupported field: ${key}.` },
        422,
      );
    }
  }

  const rawEmail = typeof parsed.email === "string" ? parsed.email.trim() : "";
  if (
    !rawEmail ||
    rawEmail.length > 254 ||
    !SINGLE_LINE_RE.test(rawEmail) ||
    !EMAIL_RE.test(rawEmail)
  ) {
    return conversionJson(
      { ok: false, error: "Enter a valid work email address." },
      422,
    );
  }

  const rawCompany =
    typeof parsed.company === "string" ? parsed.company.trim() : "";
  if (
    !rawCompany ||
    rawCompany.length > 120 ||
    !SINGLE_LINE_RE.test(rawCompany)
  ) {
    return conversionJson(
      {
        ok: false,
        error: "Enter a company or firm name (up to 120 characters).",
      },
      422,
    );
  }

  let plan: LeadPlan = "pro";
  const hasPlan = parsed.plan !== undefined && parsed.plan !== "";
  const hasTier = parsed.tier !== undefined && parsed.tier !== "";
  if (hasPlan || hasTier) {
    const parsedPlan = hasPlan ? parsePlan(parsed.plan) : null;
    const parsedTier = hasTier ? parsePlan(parsed.tier) : null;
    if ((hasPlan && !parsedPlan) || (hasTier && !parsedTier)) {
      return conversionJson(
        { ok: false, error: `Plan must be one of: ${ALLOWED_PLANS.join(", ")}.` },
        422,
      );
    }
    if (parsedPlan && parsedTier && parsedPlan !== parsedTier) {
      return conversionJson(
        {
          ok: false,
          error: "Plan and tier must match when both are provided.",
        },
        422,
      );
    }
    plan = (parsedPlan ?? parsedTier)!;
  }

  let currency: BillingCurrency = "EUR";
  if (parsed.currency !== undefined && parsed.currency !== "") {
    const parsedCurrency = parseCurrency(parsed.currency);
    if (!parsedCurrency) {
      return conversionJson(
        {
          ok: false,
          error: `Currency must be one of: ${BILLING_CURRENCIES.join(", ")}.`,
        },
        422,
      );
    }
    currency = parsedCurrency;
  }

  let notes = "";
  if (parsed.notes !== undefined) {
    if (
      typeof parsed.notes !== "string" ||
      parsed.notes.length > 1000 ||
      !NOTES_RE.test(parsed.notes)
    ) {
      return conversionJson(
        { ok: false, error: "Keep notes to 1,000 characters or fewer." },
        422,
      );
    }
    notes = parsed.notes.trim();
  }

  const emailAllowed = await checkRateLimit(
    env,
    "lead_email",
    rawEmail.toLowerCase(),
    3,
    600_000,
  );
  if (!emailAllowed) {
    return conversionJson(
      {
        ok: false,
        error:
          "Too many invoice requests for this email. Wait a few minutes or email nitin@pistacks.com.",
      },
      429,
    );
  }

  const digest = await sha256Hex(
    JSON.stringify([rawEmail.toLowerCase(), rawCompany, plan, currency, notes]),
  );
  const referenceId = `ref_${digest.slice(0, 24)}`;
  const planLabel = PLAN_LABELS[plan];
  const subject = `ClearCBAM ${planLabel} · Wise B2B invoice (${currency}) · ${referenceId}`;
  const text = [
    subject,
    `Company: ${rawCompany}`,
    `Reply to: ${rawEmail}`,
    `Plan: ${planLabel}`,
    `Preferred billing currency: ${currency}`,
    ...(notes ? ["", `Notes: ${notes}`] : []),
  ]
    .join("\r\n")
    .trimEnd();

  const query = new URLSearchParams({ subject, body: text })
    .toString()
    .replaceAll("+", "%20");
  const mailtoHref = `mailto:nitin@pistacks.com?${query}`;

  const internal = request.headers.get("X-PiStack-Internal") === "1";
  if (internal) {
    return conversionJson(
      {
        ok: true,
        referenceId,
        plan,
        currency,
        delivered: false,
        mailtoHref,
        nextSteps: `Dry run only (${referenceId}). No email was sent.`,
      },
      200,
    );
  }

  const emailBinding = Reflect.get(env, "INTAKE_EMAIL") as
    | SendEmail
    | undefined;
  if (!emailBinding || typeof emailBinding.send !== "function") {
    return conversionJson(
      {
        ok: false,
        delivered: false,
        referenceId,
        plan,
        currency,
        mailtoHref,
        error:
          "Invoice delivery is temporarily unavailable. Email nitin@pistacks.com to finish your request.",
      },
      503,
    );
  }

  try {
    await emailBinding.send({
      from: "intake@pistacks.com",
      to: "nitin.sngwn@gmail.com",
      replyTo: rawEmail,
      subject,
      text,
    });
  } catch {
    return conversionJson(
      {
        ok: false,
        delivered: false,
        referenceId,
        plan,
        currency,
        mailtoHref,
        error:
          "Could not deliver your invoice request right now. Email nitin@pistacks.com directly or try again.",
      },
      502,
    );
  }

  emit(ctx, {
    kind: "funnel",
    stage: "lead_intent",
    route: "/api/v1/lead",
    context: `${plan}:${currency}:${referenceId}`,
  });

  return conversionJson(
    {
      ok: true,
      delivered: true,
      referenceId,
      plan,
      currency,
      mailtoHref,
      nextSteps: `Invoice request sent (${referenceId}). Expect a ${currency} Wise B2B invoice from ClearCBAM within 1 business day.`,
    },
    200,
  );
}

export async function handlePriceFeedback(req: Request, env: Env, raw: string) {
  if (req.method !== "POST") return conversionJson({ error: "Use POST" }, 405);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return conversionJson({ error: "Expected JSON" }, 400);
  }
  const email = typeof data?.email === "string" ? data.email.trim() : "";
  if (
    email.length > 254 ||
    !SINGLE_LINE_RE.test(email) ||
    !EMAIL_RE.test(email)
  )
    return conversionJson({ error: "Enter a valid email address." }, 400);
  const note = typeof data.note === "string" ? data.note.trim() : "";
  const targetPrice = String(
    data.targetPrice ??
      note.match(/^(?:[$€£]\s*)?\d+(?:[.,]\d{1,2})?/)?.[0] ??
      "",
  ).trim();
  if (
    note.length > 500 ||
    targetPrice.length > 80 ||
    (note && !SINGLE_LINE_RE.test(note)) ||
    (targetPrice && !SINGLE_LINE_RE.test(targetPrice))
  )
    return conversionJson({ error: "Invalid price or note." }, 400);
  const ip = req.headers.get("cf-connecting-ip");
  if (
    ip &&
    !(await checkRateLimit(env, "feedback", await sha256Hex(ip), 5, 60000))
  )
    return conversionJson({ error: "Try again in a minute." }, 429);
  try {
    const response = await fetch(
      "https://ops.pistacks.com/v1/evals/price-feedback",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app: "clearcbam",
          email,
          targetPrice,
          note,
          plan:
            data.plan === "pack29" || data.plan === "pass99"
              ? data.plan
              : "pro",
          timestamp: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (response.ok) return conversionJson({ ok: true }, 200);
  } catch {}
  return conversionJson({ error: "Feedback unavailable. Please retry." }, 502);
}
