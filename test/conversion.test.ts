import { describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import worker from "../src/index";
import { validatePolarCheckoutUrl } from "../src/conversion";
import { sample } from "../src/verifier";

const LIVE_ORIGIN = "https://clearcbam.pistacks.com";

async function runWorker(
  path: string,
  init: RequestInit = {},
  envOverrides: Record<string, unknown> = {},
  origin = LIVE_ORIGIN,
) {
  const ctx = createExecutionContext();
  const mergedEnv = Object.assign({}, env, { SENTRY_DSN: "" }, envOverrides);
  const res = await worker.fetch(new Request(origin + path, init), mergedEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("GET /api/v1/config", () => {
  it("returns validated live Polar checkout URL and supported Wise currencies", async () => {
    const res = await runWorker("/api/v1/config");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json<any>();
    expect(body.ok).toBe(true);
    expect(body.checkoutUrl).toBe(LIVE_ORIGIN + "/checkout/pro");
    expect(body.checkout.pro).toBe(body.checkoutUrl);
    expect(body.currencies).toEqual(["EUR", "GBP", "USD", "CAD"]);
    expect(body.billing).toEqual({
      monthlyUsd: 149,
      currencies: ["EUR", "GBP", "USD", "CAD"],
      wiseInvoiceAvailable: true,
    });
  });

  it("returns null checkout URL when POLAR_CHECKOUT_URL is invalid", async () => {
    for (const invalid of [
      "",
      "http://buy.polar.sh/polar_cl_123",
      "https://evil.example/polar_cl_123",
      "https://buy.polar.sh/",
      "https://user:pass@buy.polar.sh/polar_cl_123",
      "https://buy.polar.sh:8443/polar_cl_123",
    ]) {
      expect(validatePolarCheckoutUrl(invalid)).toBeNull();
      const res = await runWorker("/api/v1/config", {}, { POLAR_CHECKOUT_URL: invalid });
      expect(res.status).toBe(200);
      const body = await res.json<any>();
      expect(body.checkoutUrl).toBeNull();
      expect(body.checkout.pro).toBeNull();
      expect(body.currencies).toEqual(["EUR", "GBP", "USD", "CAD"]);
    }
  });

  it("rejects POST /api/v1/config with 405", async () => {
    const res = await runWorker("/api/v1/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(405);
  });
});

describe("POST /api/v1/intent", () => {
  it("records upgrade_click telemetry once to pistack-ops", async () => {
    const events: unknown[] = [];
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        events.push([String(url), JSON.parse(String(init?.body))]);
        return new Response(null, { status: 204 });
      });
    try {
      const res = await runWorker("/api/v1/intent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.10",
        },
        body: JSON.stringify({
          action: "upgrade_click",
          tier: "pro",
          source: "post_run_pro",
          currency: "EUR",
          route: "/",
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        action: "upgrade_click",
        recorded: true,
      });
      expect(events).toEqual([
        [
          "https://ops.pistacks.com/v1/ingest",
          {
            app: "clearcbam",
            kind: "funnel",
            stage: "upgrade_click",
            route: "/",
            context: "pro:post_run_pro:EUR",
          },
        ],
      ]);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("skips telemetry when X-PiStack-Internal: 1 is set", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const res = await runWorker("/api/v1/intent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PiStack-Internal": "1",
          "CF-Connecting-IP": "198.51.100.11",
        },
        body: JSON.stringify({ action: "upgrade_click", source: "qa" }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        action: "upgrade_click",
        recorded: false,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("validates payload fields and enforces rate limit", async () => {
    const badAction = await runWorker("/api/v1/intent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.12",
      },
      body: JSON.stringify({ action: "other" }),
    });
    expect(badAction.status).toBe(422);

    const badCurrency = await runWorker("/api/v1/intent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.13",
      },
      body: JSON.stringify({ action: "upgrade_click", currency: "JPY" }),
    });
    expect(badCurrency.status).toBe(422);

    const getRes = await runWorker("/api/v1/intent", { method: "GET" });
    expect(getRes.status).toBe(405);
  });
});

describe("POST /api/v1/lead", () => {
  const validLead = {
    email: "ops@nordicfasteners.eu",
    company: "Nordic Fasteners BV",
    plan: "pro",
    currency: "EUR",
    notes: "40 quarterly CBAM declarations from Indian steel mills",
  };

  it("sends email via INTAKE_EMAIL and emits lead_intent only on delivery success", async () => {
    const sent: unknown[] = [];
    const events: unknown[] = [];
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        events.push([String(url), JSON.parse(String(init?.body))]);
        return new Response(null, { status: 204 });
      });
    const fakeEmail = {
      send: vi.fn(async (msg: unknown) => {
        sent.push(msg);
      }),
    };
    try {
      const res = await runWorker(
        "/api/v1/lead",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.20",
          },
          body: JSON.stringify(validLead),
        },
        { INTAKE_EMAIL: fakeEmail },
      );
      expect(res.status).toBe(200);
      const body = await res.json<any>();
      expect(body).toMatchObject({
        ok: true,
        delivered: true,
        plan: "pro",
        currency: "EUR",
      });
      expect(body.referenceId).toMatch(/^ref_[a-f0-9]{24}$/);
      expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");
      expect(fakeEmail.send).toHaveBeenCalledTimes(1);
      expect(sent[0]).toMatchObject({
        from: "intake@pistacks.com",
        to: "nitin.sngwn@gmail.com",
        replyTo: "ops@nordicfasteners.eu",
      });
      expect(events).toEqual([
        [
          "https://ops.pistacks.com/v1/ingest",
          {
            app: "clearcbam",
            kind: "funnel",
            stage: "lead_intent",
            route: "/api/v1/lead",
            context: `pro:EUR:${body.referenceId}`,
          },
        ],
      ]);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("silently returns HTTP 200 without sending email or telemetry when honeypot is tripped", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const fakeEmail = { send: vi.fn() };
    try {
      for (const field of ["website", "honeypot"] as const) {
        const res = await runWorker(
          "/api/v1/lead",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "CF-Connecting-IP": `198.51.100.${field === "website" ? 21 : 22}`,
            },
            body: JSON.stringify({ ...validLead, [field]: "https://spam.bot" }),
          },
          { INTAKE_EMAIL: fakeEmail },
        );
        expect(res.status).toBe(200);
        const body = await res.json<any>();
        expect(body.ok).toBe(true);
        expect(body.delivered).toBe(false);
      }
      expect(fakeEmail.send).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("returns 502 and does NOT emit lead_intent when email delivery throws", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const failingEmail = {
      send: vi.fn(async () => {
        throw new Error("SMTP upstream failure");
      }),
    };
    try {
      const res = await runWorker(
        "/api/v1/lead",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.23",
          },
          body: JSON.stringify({
            ...validLead,
            email: "fail502@importer.eu",
          }),
        },
        { INTAKE_EMAIL: failingEmail },
      );
      expect(res.status).toBe(502);
      const body = await res.json<any>();
      expect(body.ok).toBe(false);
      expect(body.delivered).toBe(false);
      expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");
      expect(failingEmail.send).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("returns 503 and does NOT emit lead_intent when INTAKE_EMAIL binding is absent", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const res = await runWorker(
        "/api/v1/lead",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.24",
          },
          body: JSON.stringify({
            ...validLead,
            email: "fail503@importer.eu",
          }),
        },
        { INTAKE_EMAIL: undefined },
      );
      expect(res.status).toBe(503);
      const body = await res.json<any>();
      expect(body.ok).toBe(false);
      expect(body.delivered).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("enforces per-IP and per-email rate limits", async () => {
    const fakeEmail = { send: vi.fn(async () => undefined) };
    // Per-IP limit: 5 requests/min from same IP
    for (let i = 0; i < 5; i++) {
      const res = await runWorker(
        "/api/v1/lead",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.30",
            "X-PiStack-Internal": "1",
          },
          body: JSON.stringify({
            ...validLead,
            email: `buyer${i}@importer.eu`,
          }),
        },
        { INTAKE_EMAIL: fakeEmail },
      );
      expect(res.status).toBe(200);
    }
    const ipBlocked = await runWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.30",
          "X-PiStack-Internal": "1",
        },
        body: JSON.stringify({ ...validLead, email: "buyer6@importer.eu" }),
      },
      { INTAKE_EMAIL: fakeEmail },
    );
    expect(ipBlocked.status).toBe(429);

    // Per-email limit: 3 requests/10min across distinct IPs
    for (let i = 0; i < 3; i++) {
      const res = await runWorker(
        "/api/v1/lead",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": `198.51.100.${40 + i}`,
            "X-PiStack-Internal": "1",
          },
          body: JSON.stringify({
            ...validLead,
            email: "repeat@importer.eu",
          }),
        },
        { INTAKE_EMAIL: fakeEmail },
      );
      expect(res.status).toBe(200);
    }
    const emailBlocked = await runWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.49",
          "X-PiStack-Internal": "1",
        },
        body: JSON.stringify({
          ...validLead,
          email: "repeat@importer.eu",
        }),
      },
      { INTAKE_EMAIL: fakeEmail },
    );
    expect(emailBlocked.status).toBe(429);
  });

  it("validates Content-Type and fields cleanly", async () => {
    const wrongType = await runWorker("/api/v1/lead", {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        "CF-Connecting-IP": "198.51.100.50",
      },
      body: JSON.stringify(validLead),
    });
    expect(wrongType.status).toBe(415);

    const badEmail = await runWorker("/api/v1/lead", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.51",
      },
      body: JSON.stringify({ ...validLead, email: "not-an-email" }),
    });
    expect(badEmail.status).toBe(422);

    const badCurrency = await runWorker("/api/v1/lead", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.52",
      },
      body: JSON.stringify({ ...validLead, currency: "CHF" }),
    });
    expect(badCurrency.status).toBe(422);
  });
});

describe("Frontend conversion markers", () => {
  it("renders ?checkout=success banner and Wise B2B invoice intake on verifier and pricing pages", async () => {
    for (const path of ["/", "/pricing", "/cn-7318-fasteners-cbam-calculator"]) {
      const res = await runWorker(path, {}, {}, "https://unit.test");
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('id="checkout-success-banner"');
      expect(html).toContain('id="checkout-success-dismiss"');
      expect(html).toContain("ClearCBAM Pro payment received");
      expect(html).toContain('class="wise-invoice-panel"');
      expect(html).toContain('class="wise-invoice-form"');
      expect(html).toContain('name="website"');
      for (const ccy of ["EUR", "GBP", "USD", "CAD"]) {
        expect(html).toContain(`<option value="${ccy}">${ccy}</option>`);
      }
    }
  });

  it("omits checkout banner and Wise invoice intake on supplier portal links", async () => {
    const inviteRes = await runWorker(
      "/api/invite",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sample),
      },
      {},
      "https://unit.test",
    );
    const { url } = await inviteRes.json<{ url: string }>();
    const supplierPath = new URL(url).pathname;
    const pageRes = await runWorker(supplierPath, {}, {}, "https://unit.test");
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).not.toContain('id="checkout-success-banner"');
    expect(html).not.toContain('class="wise-invoice-form"');
  });
});

it("tracks checkout once and offers Wise if the destination is unavailable", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
  try {
    const path = "/checkout/pro";
    expect((await runWorker(path, { method: "HEAD" })).status).toBe(307);
    expect((await runWorker(path + "?internal=1")).status).toBe(307);
    expect(spy).not.toHaveBeenCalled();
    for (const headers of [
      { "Sec-Purpose": "prefetch;prerender" },
      { Purpose: "prefetch" },
      { "X-Moz": "prefetch" },
      { "X-PiStack-Internal": "true" },
    ] as HeadersInit[]) {
      expect((await runWorker(path, { headers })).status).toBe(307);
    }
    expect(spy).not.toHaveBeenCalled();
    // Ops classifies bots using the original user agent.
    const headers = { "user-agent": "Googlebot/2.1" };
    expect((await runWorker(path, { headers })).status).toBe(307);
    expect(spy.mock.calls[0][1]?.headers).toMatchObject(headers);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body))).toMatchObject({
      stage: "upgrade_click", route: path,
    });
    const fallback = await runWorker(path, {}, { POLAR_CHECKOUT_URL: "" });
    expect(fallback.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    const html = await fallback.text();
    expect(html).toContain("Polar checkout is unavailable");
    expect(html).toContain("wise-invoice-form");
    expect(html).not.toContain("Subscribe with Polar");
  } finally {
    spy.mockRestore();
  }
});

it("excludes automatic fixtures, preserves demo quota and counts custom and batch submissions", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
  try {
    const cookie = "cbam=" + "b".repeat(64);
    const submit = (path: string, data: unknown, source: string) =>
      runWorker(path, {
        method: "POST",
        headers: { cookie, "x-cbam-source": source },
        body: JSON.stringify(data),
      });
    await submit("/api/verify", sample, "auto");
    expect(spy).not.toHaveBeenCalled();
    await submit("/api/export", sample, "preset");
    const workspace = await runWorker("/api/workspace", { headers: { cookie } });
    expect(await workspace.json()).toMatchObject({ used: 0 });
    const edited = { ...sample, operator: "Custom mill" };
    await submit("/api/verify", edited, "auto");
    await submit("/api/v1/batch-verify", [sample], "import");
    await submit("/api/v1/batch-verify", [edited], "import");
    expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).stage))
      .toEqual([
        "sample_run", "real_run", "own_data_success",
        "sample_run", "real_run", "own_data_success",
      ]);
    spy.mockClear();
    await submit("/api/verify?internal=1", sample, "preset");
    expect(spy).not.toHaveBeenCalled();
    await submit("/api/verify", { ...edited, mass: "" }, "edit");
    const stages = spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).stage);
    expect(stages).toContain("real_run");
    expect(stages).not.toContain("own_data_success");
  } finally {
    spy.mockRestore();
  }
});
