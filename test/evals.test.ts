import { afterEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { page } from "../src/pages";
import worker from "../src/index";
import { sample } from "../src/verifier";

const testToken = crypto.randomUUID();
const live = "https://clearcbam.pistacks.com";
const runs = "https://ops.pistacks.com/v1/evals/real-runs";
const feedback = "/api/price-feedback";
const own = { ...sample, operator: "Custom mill" };
const mcp = (row: unknown) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: {
    name: "verify_and_compile_cbam_declaration",
    arguments: row,
  },
});
async function post(
  path: string,
  data: unknown,
  headers: Record<string, string> = {},
  origin = live,
  token: string | null = testToken,
) {
  const ctx = createExecutionContext();
  const result = await worker.fetch(
    new Request(origin + path, {
      method: "POST",
      headers,
      body: JSON.stringify(data),
    }),
    Object.assign({}, env, {
      SENTRY_DSN: "",
      OPS_EVAL_INGEST_TOKEN: token ?? undefined,
    }),
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return result;
}
afterEach(() => {
  vi.restoreAllMocks();
});
it("validates feedback and forwards only the Pro feedback fields without an upgrade event", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  for (const email of ["", "bad", "a@b", 1, "a@b.co\nBcc:x@y.co"])
    expect((await post(feedback, { email })).status).toBe(400);
  expect(spy).not.toHaveBeenCalled();
  const email = "buyer@example.org";
  expect(
    (await post(feedback, { email, note: "$45 per month", app: "other" }))
      .status,
  ).toBe(200);
  expect(spy).toHaveBeenCalledTimes(1);
  const [[url, init]] = spy.mock.calls;
  expect(url).toBe("https://ops.pistacks.com/v1/evals/price-feedback");
  expect(JSON.parse(String(init?.body))).toEqual({
    app: "clearcbam",
    email,
    plan: "pro",
    note: "$45 per month",
    targetPrice: "$45",
    timestamp: expect.any(String),
  });
  spy.mockRejectedValue(new Error("offline"));
  expect((await post(feedback, { email })).status).toBe(502);
});
it("renders collapsed feedback outside the checkout link", () => {
  expect(page("/pricing", "/checkout/pro")).toContain(
    `</a><details class="price-feedback">
<summary>Need a lower price? Tell us what's fair.</summary>
<form method="post" action="/api/price-feedback">`,
  );
});
it("skips eval delivery without a secret", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  expect((await post("/api/verify", own, {}, live, null)).status).toBe(200);
  expect(spy.mock.calls.some(([url]) => url === runs)).toBe(false);
});
it("skips presets, internal, local and QA verifications", async () => {
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  await post("/api/verify", sample);
  await post("/api/v1/batch-verify", [sample]);
  await post("/mcp", mcp(sample));
  await post("/api/verify", own, { "X-PiStack-Internal": "1" });
  await post("/api/export?internal=1", own);
  await post("/api/verify", own, {}, "http://localhost:5104");
  await post("/api/verify", own, { "user-agent": "PiStackVerifier/1.0" });
  await post("/api/verify?qa=1", own);
  await post("/api/verify?sample_run=1", own);
  await post("/api/verify?preview=1", own);
  await post("/api/verify", own, { "x-cbam-source": "sample_run" });
  await post("/api/verify", own, {}, "https://preview.clearcbam.workers.dev");
  expect(spy.mock.calls.filter(([url]) => url === runs)).toHaveLength(0);
});
it("captures normalized REST and MCP runs and scrubs inputs and generated files", async () => {
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  const row = {
    ...own,
    proof: "4111 1111 1111 1111",
    operator: "Bearer private-token",
    installation: "buyer@example.org",
    apiKey: "never-send",
  };
  await post("/api/verify", row);
  await post("/api/export", row);
  await post("/api/v1/batch-verify", [row]);
  await post("/mcp", mcp(row));
  const calls = spy.mock.calls.filter(([url]) => url === runs);
  expect(calls).toHaveLength(4);
  expect(
    calls.map(([, init]) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe(`Bearer ${testToken}`);
      expect(headers.has("X-PiStack-Internal")).toBe(false);
      const body = String(init?.body);
      expect(body).not.toMatch(
        /4111|private-token|never-send|buyer@|NL123456789/,
      );
      const event = JSON.parse(body);
      expect(event).toMatchObject({
        app: "clearcbam",
        isSample: false,
        isInternal: false,
        runId: expect.any(String),
        inputPayload: [{ cn: own.cn }],
        outputPayload: { results: expect.any(Array) },
        warnings: [],
        errors: expect.any(Array),
        ts: expect.any(String),
        durationMs: expect.any(Number),
      });
      return event.route;
    }),
  ).toEqual(["/api/verify", "/api/export", "/api/v1/batch-verify", "/mcp"]);
});
it("bounds multibyte payloads and tolerates collector failure", async () => {
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("offline"));
  expect(
    (
      await post(
        "/api/verify",
        Array(100).fill({ operator: "界".repeat(300), mass: "" }),
      )
    ).status,
  ).toBe(200);
  const body = String(spy.mock.calls.find(([url]) => url === runs)?.[1]?.body);
  expect(new TextEncoder().encode(body).length).toBeLessThan(65536);
  const event = JSON.parse(body);
  expect(event.inputPayload.truncated).toBe(true);
  expect(event.errors.length).toBeGreaterThan(0);
  for (const part of [event.inputPayload, event.outputPayload])
    expect(new TextEncoder().encode(JSON.stringify(part)).length).toBeLessThan(
      65536,
    );
});
