import type { OpsContext } from "./index";
import type { Row, check } from "./verifier";

const secret =
  /bearer\s+|(?:password|passwd|access[_ -]?key|secret|token|api[_ -]?key|license[_ -]?key|authorization|cvv|cvc)\s*["']?\s*[:= ]|(?:AKIA|sk[-_]|gh[pousr]_|xox[baprs]-|eyJ)[\w.-]{8,}|(?:\d[ -]?){13,19}|[A-Z]{5}\d{4}[A-Z]/i;

// Only normalized declaration fields and compiler output reach this boundary.
function bounded(value: unknown) {
  const json = JSON.stringify(value, (_, field) =>
    typeof field === "string" && secret.test(field) ? "[redacted]" : field,
  );
  if (new TextEncoder().encode(json).length < 65536) return JSON.parse(json);
  // Leave room for escaping when the preview itself is serialized.
  return { truncated: true, preview: json.slice(0, 10000) };
}

export function captureRun(
  ctx: OpsContext,
  req: Request,
  started: number,
  sampleOnly: boolean,
  rows: Row[],
  report: { results: ReturnType<typeof check>[] },
) {
  if (!ctx || sampleOnly) return;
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
    url.searchParams.has("internal", "true") ||
    url.searchParams.has("sample_run") ||
    url.searchParams.has("probe") ||
    req.headers.has("x-pistack-qa") ||
    /^(qa|probe|sample_run|test)$/i.test(req.headers.get("x-cbam-source") || "")
  )
    return;
  const send = async () => {
    const now = Date.now();
    await fetch("https://ops.pistacks.com/v1/evals/real-runs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PiStack-Internal": "1",
      },
      body: JSON.stringify({
        app: "clearcbam",
        route: url.pathname,
        runId: crypto.randomUUID(),
        isSample: false,
        isInternal: false,
        inputPayload: bounded(rows),
        outputPayload: bounded(report),
        warnings: [],
        errors: report.results.flatMap((row) => row.errors).slice(0, 100),
        durationMs: now - started,
        ts: new Date(now).toISOString(),
      }),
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
