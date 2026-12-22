import type { OpsContext } from "./index";
import type { Row, check } from "./verifier";

const secret =
  /bearer\s+|(?:password|passwd|access[_ -]?key|secret|token|api[_ -]?key|license[_ -]?key|authorization|cvv|cvc)\s*["']?\s*[:= ]|(?:AKIA|sk[-_]|gh[pousr]_|xox[baprs]-|eyJ)[\w.-]{8,}|(?:\d[ -]?){13,19}|[A-Z]{5}\d{4}[A-Z]/i;

// Omit operator, installation, EORI and proof, including copies in generated files.
function evalInput(row: Row) {
  const numeric = (value: string) =>
    /^-?\d*(?:\.\d+)?$/.test(value) ? value : "[redacted]";
  return {
    cn: /^\d{8}$/.test(row.cn) ? row.cn : "[redacted]",
    period: /^\d{4}-Q[1-4]$/.test(row.period) ? row.period : "[redacted]",
    origin: /^[A-Z]{2}$/.test(row.origin) ? row.origin : "[redacted]",
    mass: numeric(row.mass),
    direct: numeric(row.direct),
    fuel: numeric(row.fuel),
    electricity: numeric(row.electricity),
    gridFactor: numeric(row.gridFactor),
    precursorMass: numeric(row.precursorMass),
    precursorEmissions: numeric(row.precursorEmissions),
    defaultEmissions: numeric(row.defaultEmissions),
    carbonPaid: numeric(row.carbonPaid),
    see: numeric(row.see),
  };
}

export function captureRun(
  ctx: OpsContext,
  req: Request,
  started: number,
  sampleOnly: boolean,
  rows: Row[],
  report: { results: ReturnType<typeof check>[] },
) {
  const token = ctx?.evalToken?.trim();
  if (!ctx || !token || sampleOnly) return;
  const url = new URL(req.url);
  if (
    /playwright|headless|webdriver|puppeteer|selenium|pistack[-_ ]?(?:verifier|qa)|probe|smoke[-_ ]?test|bot\b|crawler|monitor|synthetic|lighthouse|curl|wget|\bqa\b/i.test(
      ctx.userAgent,
    ) ||
    !rows.some(
      (row) =>
        row.eori ||
        row.cn ||
        row.operator ||
        row.mass ||
        row.origin ||
        row.period,
    ) ||
    url.searchParams.has("qa") ||
    url.searchParams.has("preview") ||
    url.searchParams.has("internal", "true") ||
    url.searchParams.has("sample_run") ||
    url.searchParams.has("probe") ||
    req.headers.has("x-pistack-qa") ||
    /^(qa|probe|preview|sample_run|test)$/i.test(
      req.headers.get("x-cbam-source") || "",
    )
  )
    return;
  const send = async () => {
    const now = Date.now();
    const results = report.results.map(
      ({ category, indirect, total, intensity, errors }) => ({
        category,
        indirect,
        total,
        intensity,
        errors,
      }),
    );
    const event = {
      app: "clearcbam",
      route: url.pathname,
      runId: crypto.randomUUID(),
      isSample: false,
      isInternal: false,
      inputPayload: rows.map(evalInput),
      outputPayload: { results },
      warnings: [],
      errors: report.results.flatMap((row) => row.errors).slice(0, 100),
      durationMs: now - started,
      ts: new Date(now).toISOString(),
    };
    let body = JSON.stringify(event, (key, field) =>
      key !== "runId" && typeof field === "string" && secret.test(field)
        ? "[redacted]"
        : field,
    );
    if (new TextEncoder().encode(body).length >= 65536) {
      body = JSON.stringify({
        ...event,
        inputPayload: { truncated: true },
        outputPayload: { truncated: true },
      });
    }
    await fetch("https://ops.pistacks.com/v1/evals/real-runs", {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body,
    });
  };
  try {
    ctx.execution.waitUntil(
      Promise.resolve()
        .then(send)
        .catch(() => undefined),
    );
  } catch {
    // Evaluation delivery must never change a declaration response.
  }
}
