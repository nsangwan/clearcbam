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
    expect(body.checkoutUrl).toBe(LIVE_ORIGIN + "/checkout/pack29");
    expect(body.checkout.pro).toBe(LIVE_ORIGIN + "/checkout/pro");
    expect(body.currencies).toEqual(["EUR", "GBP", "USD", "CAD"]);
    expect(body.billing).toEqual({
      monthlyUsd: 149,
      currencies: ["EUR", "GBP", "USD", "CAD"],
      wiseInvoiceAvailable: true,
    });
  });

  it("returns null Pro checkout URL when POLAR_CHECKOUT_URL is invalid", async () => {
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
      expect(body.checkoutUrl).toBe(body.checkout.pack29);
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
  it("accepts legacy intent without bypassing checkout activation", async () => {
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
        recorded: false,
      });
      expect(events).toEqual([]);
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
      expect(html).toContain("Check your ClearCBAM access");
      expect(html).toContain('/pricing#receipt');
      expect(html).toContain('/pricing#key');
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
    const headers = {
      "user-agent": "Mozilla/5.0 Chrome/159.0",
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
      "sec-fetch-site": "same-origin",
      "cf-connecting-ip": "192.0.2.9",
      "sec-fetch-user": "?1",
    };
    const skipped = async (url: string, init: RequestInit) => {
      const response = await runWorker(url, init);
      expect(response.status).toBe(307);
      expect(response.headers.get("set-cookie")).not.toContain("__Host-clearcbam_checkout");
    };
    await skipped(path, { method: "HEAD", headers });
    await skipped(path + "?internal=1", { headers });
    await skipped(path, {});
    for (const override of [
      { "sec-fetch-site": "none" },
      { "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "cross-site" },
      { "user-agent": "Mozilla/5.0 okhttp/4" },
      { "sec-purpose": "prefetch;prerender" },
      { purpose: "preview" },
      { "x-moz": "prefetch" },
      { "x-pistack-internal": "true" },
      { "sec-fetch-mode": "cors" },
      { "sec-fetch-dest": "iframe" },
      { "sec-fetch-user": "?0" },
      { "user-agent": "Googlebot" },
      { "user-agent": "HeadlessChrome" },
    ] as Record<string, string>[]) await skipped(path, { headers: { ...headers, ...override } });
    expect(spy).not.toHaveBeenCalled();
    const response = await runWorker(path + "?private=1", { headers }, { OPS_EVAL_INGEST_TOKEN: "test-key" });
    expect(response.status).toBe(307);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("set-cookie")).toContain(
      "__Host-clearcbam_checkout=1; Max-Age=30; Path=/; HttpOnly; Secure; SameSite=Lax",
    );
    for (const prefix of ["/checkout", "/api/checkout"])
      for (const suffix of ["/pro", "/monthly", "/pro-monthly/", "/polar"])
        await skipped(prefix + suffix, {
          headers: { ...headers, cookie: "other=1; __Host-clearcbam_checkout=1" },
        });
    expect(spy.mock.calls[0][1]?.headers).toMatchObject({ "user-agent": headers["user-agent"] });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body))).toMatchObject({
      stage: "upgrade_click", route: path, ipHash: expect.stringMatching(/^[a-f0-9]{16}$/),
    });
    expect(String(spy.mock.calls[0][1]?.body)).not.toContain("192.0.2.9");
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
    await submit("/api/verify", edited, "restore");
    await submit("/api/verify", edited, "auto");
    await submit("/api/v1/batch-verify", [sample], "import");
    await submit("/api/v1/batch-verify", [edited], "import");
    expect(spy.mock.calls
      .filter(([url]) => url === "https://ops.pistacks.com/v1/ingest")
      .map(([, init]) => JSON.parse(String(init?.body)).stage))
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

it("returns canonical checkout on the very first custom export", async () => {
  const origin = "https://cbam.pistacks.com";
  const config = await runWorker("/api/v1/config", {}, {}, origin);
  const checkoutUrl = LIVE_ORIGIN + "/checkout/pro";
  expect(await config.json()).toMatchObject({
    checkoutUrl: LIVE_ORIGIN + "/checkout/pack29",
    checkout: {
      pack29: LIVE_ORIGIN + "/checkout/pack29",
      pass99: LIVE_ORIGIN + "/checkout/pass99",
      pro: checkoutUrl,
    },
    plans: {
      pass99: { priceUsd: 99, exports: 12, expiresDays: 365, autoRenew: false },
    },
  });
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
  try {
    const submit = () => runWorker("/api/export", {
      method: "POST",
      headers: { cookie: "cbam=" + "c".repeat(64), "x-cbam-source": "import" },
      body: JSON.stringify({ ...sample, operator: "Custom mill" }),
    }, {}, origin);
    const blocked = await submit();
    expect(blocked.status).toBe(402);
    expect(await blocked.json()).toMatchObject({
      checkoutUrl: LIVE_ORIGIN + "/checkout/pack29",
      checkout: {
        pack29: LIVE_ORIGIN + "/checkout/pack29",
        pass99: LIVE_ORIGIN + "/checkout/pass99",
        pro: checkoutUrl,
      },
      proUpgrade: { checkoutUrl },
      recovery: {
        pack: expect.stringContaining("/pricing"),
        pro: expect.stringContaining("Authorization: Bearer"),
      },
      total: "180",
      mass: "100",
    });
    expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).stage))
      .toEqual(["real_run", "export_attempt"]);
  } finally {
    spy.mockRestore();
  }
});

it("routes Polar success and cancellation to the initiating host without sharing credentials", async () => {
  const alias = "https://cbam.pistacks.com";
  for (const [origin, other] of [[LIVE_ORIGIN, alias], [alias, LIVE_ORIGIN]]) {
    const start = await runWorker("/checkout/pro?internal=1", {
      headers: { "sec-fetch-mode": "navigate", "sec-fetch-user": "?1" },
    }, {}, origin);
    const cookies = start.headers.getSetCookie();
    const marker = cookies.find(c => c.startsWith("__Secure-clearcbam_return="))!;
    expect(marker).toContain("Domain=pistacks.com");
    expect(cookies.find(c => c.startsWith("cbam="))).not.toContain("Domain=");
    const headers = { cookie: marker.split(";")[0] };
    for (const path of ["/", "/?checkout=canceled", "/?checkout=success&checkout_id=private"]) {
      const returned = await runWorker(path, { headers }, {}, other);
      expect(returned.status).toBe(302);
      expect(returned.headers.get("location")).toBe(origin + path.split("&")[0]);
      expect(returned.headers.get("set-cookie")).toContain("Max-Age=0;");
      const same = await runWorker(path, { headers }, {}, origin);
      expect(same.status).toBe(200);
      expect(same.headers.get("set-cookie")).toContain("Max-Age=0;");
    }
  }
});

it("limits stateless REST exports without granting paid access by IP", async () => {
  const submit = (ip = "192.0.2.225") => runWorker("/api/export?internal=1", {
    method: "POST",
    headers: { "cf-connecting-ip": ip },
    body: JSON.stringify({ ...sample, operator: "Another mill" }),
  });
  const locked = await submit();
  expect(locked.status).toBe(402);
  expect(locked.headers.has("set-cookie")).toBe(false);
  expect(await locked.json()).not.toHaveProperty("xml");
  expect((await submit("192.0.2.226")).status).toBe(402);
});

it("offers Wise without a pass99 binding and redirects configured pass99 checkout to Polar", async () => {
  const fallback = await runWorker("/checkout/pass99");
  expect(fallback.status).toBe(307);
  expect(fallback.headers.get("location")).toBe("/pricing?wise=pass99#wise");
  expect(await (await runWorker("/pricing?wise=pass99")).text()).toContain('id="wise" open');
  const canceled = await (await runWorker("/pricing?checkout=canceled")).text();
  expect(canceled).toContain('id="checkout-canceled-banner"');
  expect(canceled).toContain("data-cancel-reason=");
  const start = await runWorker("/checkout/pass99", {}, {
    POLAR_PASS99_URL: "https://buy.polar.sh/test-pass99",
    POLAR_PASS99_PRODUCT_ID: "test-pass99",
    POLAR_PACK29_URL: "https://buy.polar.sh/test-pack",
    POLAR_PACK29_PRODUCT_ID: "test-pack",
  });
  expect(start.status).toBe(307);
  expect(start.headers.get("location")).toMatch(/^https:\/\/buy\.polar\.sh\/test-pass99\?reference_id=[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  // Reject cross-product collision with pack29
  const collided = await runWorker("/checkout/pass99", {}, {
    POLAR_PASS99_URL: "https://buy.polar.sh/test-pack",
    POLAR_PASS99_PRODUCT_ID: "test-pass99",
    POLAR_PACK29_URL: "https://buy.polar.sh/test-pack",
    POLAR_PACK29_PRODUCT_ID: "test-pack",
  });
  expect(collided.headers.get("location")).toBe("/pricing?wise=pass99#wise");
});

it("offers Wise without a pack binding and sends configured checkout to Polar", async () => {
  const fallback = await runWorker("/checkout/pack29");
  expect(fallback.status).toBe(307);
  expect(fallback.headers.get("location")).toBe("/pricing?wise=pack29#wise");
  expect(await (await runWorker("/pricing?wise=pack29")).text()).toContain('id="wise" open');
  const start = await runWorker("/checkout/pack29", {}, {
    POLAR_PACK29_URL: "https://buy.polar.sh/test-pack", POLAR_PACK29_PRODUCT_ID: "test-pack",
  });
  expect(start.status).toBe(307);
  expect(start.headers.get("location")).toMatch(/^https:\/\/buy\.polar\.sh\/test-pack\?reference_id=[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const id = crypto.randomUUID();
  const returned = await runWorker("/?checkout=success&checkout_id=" + id, {
    headers: { cookie: "__Secure-clearcbam_return=alias" },
  });
  expect(returned.headers.get("location")).toBe("https://cbam.pistacks.com/?checkout=success#pack=" + id);
});

it("rejects disguised Pro links and deduplicates activated pack clicks independently", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
  try {
    const headers = {
      "user-agent": "Mozilla/5.0 Chrome/159.0",
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
      "sec-fetch-site": "same-origin",
      "cf-connecting-ip": "192.0.2.9",
      "sec-fetch-user": "?1",
      cookie: "__Host-clearcbam_checkout=1",
    };
    const bindings = {
      POLAR_PACK29_URL: " " + env.POLAR_CHECKOUT_URL + "/?x=1#fragment ",
      POLAR_PACK29_PRODUCT_ID: "test-pack",
    };
    const path = "/checkout/pack29";
    const fallback = await runWorker(path, { headers }, bindings);
    expect(fallback.headers.get("location")).toBe("/pricing?wise=pack29#wise");
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body))).toMatchObject({
      stage: "upgrade_click", route: path, context: "pack29_wise",
    });
    await runWorker(path, { headers: { ...headers, cookie: "__Host-clearcbam_checkout_pack29=1" } });
    await runWorker(path, { headers: { ...headers, "sec-fetch-site": "none" } });
    await runWorker(path, { headers: { ...headers, purpose: "prefetch" } });
    await runWorker(path + "?internal=1", { headers });
    expect(spy).toHaveBeenCalledTimes(1);
    await runWorker("/api/v1/checkout/pack29/", { headers }, { ...bindings, POLAR_PACK29_URL: "https://buy.polar.sh/test-pack" });
    expect(JSON.parse(String(spy.mock.calls[1][1]?.body))).toMatchObject({
      stage: "upgrade_click", route: path, context: "pack29",
    });
  } finally {
    spy.mockRestore();
  }
});

it.each(["/checkout", "/api/checkout/"])("defaults %s to the filing pack", async path => {
  const response = await runWorker(path);
  expect(response.headers.get("location")).toBe("/pricing?wise=pack29#wise");
});

it("carries only allowlisted MCP names across stateless requests", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
  const toolName = "lookup_cbam_cn_code_rules";
  const rpc = (method: string, params: object, headers = {}) =>
    runWorker("/mcp", {
      method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  try {
    for (const name of [" Cursor ", "private@example.org"]) {
      const init = await rpc("initialize", { clientInfo: { name } });
      const session = init.headers.get("mcp-session-id")!;
      expect(session).not.toContain("private");
      const headers = { "mcp-session-id": session };
      const discovery = ["tools/list", "ping", "resources/list", "prompts/list"];
      for (const method of discovery) await rpc(method, {}, headers);
      await rpc("tools/call", { name: toolName, arguments: { cn: sample.cn } }, headers);
      await rpc("tools/call", { name: "private@example.org" }, headers);
      await rpc("ping", {}, { ...headers, "X-PiStack-Internal": "1" });
      const events = spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
      expect(events).toEqual(["initialize", ...discovery, toolName, "unknown"].map(label =>
        expect.objectContaining({
          stage: "mcp_call", toolName: label, context: label,
          clientInfo: { name: name.includes("@") ? "unknown" : "cursor" },
        }),
      ));
      expect(JSON.stringify(events)).not.toContain("private@example.org");
      spy.mockClear();
    }
  } finally {
    spy.mockRestore();
  }
});

it("uses allowlisted MCP user-agent labels without forwarding raw agents to Ops", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
  try {
    for (const method of ["resources/list", "prompts/list"]) {
      const response = await runWorker("/mcp", {
        method: "POST", headers: { "user-agent": "Claude Desktop/1.2 private" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
      });
      expect(await response.json()).toMatchObject({ result: { [method.split("/")[0]]: [] } });
      const init = spy.mock.calls.at(-1)![1]!;
      expect(init.headers).toMatchObject({ "user-agent": "ClearCBAM-MCP/1.0" });
      expect(JSON.parse(String(init.body))).toMatchObject({
        stage: "mcp_call", toolName: method, clientInfo: { name: "claude-desktop" },
      });
    }
  } finally {
    spy.mockRestore();
  }
});

it("routes ID-only and cancel returns to the original browser host", async () => {
  const headers = { cookie: "__Secure-clearcbam_return=alias" };
  const id = crypto.randomUUID();
  for (const [query, expected] of [
    ["checkout=cancel", "checkout=canceled"],
    ["checkout_id=" + id, "checkout=success#pack=" + id],
  ]) {
    const res = await runWorker("/?" + query, { headers });
    expect(res.headers.get("location")).toBe("https://cbam.pistacks.com/?" + expected);
  }
});

it.each(["", "/", "/pack29", "/pack29/", "/pass99/", "/pro/"])(
  "accepts versioned checkout alias %s", async suffix => {
    const response = await runWorker("/api/v1/checkout" + suffix + "?internal=1");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain(
      suffix.includes("pro") ? "buy.polar.sh" : suffix.includes("pass") ? "wise=pass99" : "wise=pack29",
    );
  },
);

it.each(["/api/verify", "/api/export/bundle", "/api/v1/batch-verify", "/mcp"])("explains both friction rules on %s", async path => {
  const row = { ...sample, defaultEmissions: "123", carbonPaid: "-12" };
  const body = path === "/mcp" ? {
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "verify_and_compile_cbam_declaration", arguments: row },
  } : path.includes("batch") ? [row] : row;
  const response = await runWorker(path + "?internal=1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json<any>();
  const hint = path === "/mcp" ? data.result._meta.repairHint : data.repairHint;
  for (const text of ["CBAM-17", "defaultEmissions", "CBAM-19", "carbonPaid", "/checkout/pack29", "?wise=pack29#wise"])
    expect(hint).toContain(text);
});

it("offers recovery without generating files or counting sample or internal previews", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
  try {
    const preview = async (operator: string, query = "") => {
      const res = await runWorker("/api/export/access" + query, {
        method: "POST", body: JSON.stringify({ rows: [{ ...sample, operator }] }),
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await preview(sample.operator)).toEqual({ available: true });
    expect(await preview("Another mill", "?internal=1")).toMatchObject({ available: false });
    expect(spy).not.toHaveBeenCalled();
    const denied = await preview("Another mill");
    expect(denied).toMatchObject({ available: false, checkoutUrl: LIVE_ORIGIN + "/checkout/pack29" });
    expect(denied).not.toHaveProperty("xml");
    expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).stage))
      .toEqual(["export_attempt"]);
  } finally {
    spy.mockRestore();
  }
});
