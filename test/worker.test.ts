import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";
import {
  createExecutionContext,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { Webhook } from "standardwebhooks";
import registry from "../server.json";
import worker from "../src/index";
import {
  check,
  sample,
  samples,
  category,
  extract,
  fields,
  type Row,
} from "../src/verifier";
import { compile, validateXML } from "../src/xmlCompiler";
import { routes } from "../src/pages";
const get = (path: string) => exports.default.fetch("https://unit.test" + path);
const post = (path: string, data: any, cookie = "") =>
  exports.default.fetch("https://unit.test" + path, {
    method: "POST",
    body: JSON.stringify(data),
    headers: { cookie },
  });
const primary = "https://clearcbam.pistacks.com";
const legacy = "https://cbam.preps.in";

it.each(["GET", "HEAD"])(
  "redirects legacy %s pages and assets",
  async (method) => {
    for (const path of ["/docs?q=a%2Fb&q=two+words", "/app.js?v=2", "/mcp"]) {
      const res = await exports.default.fetch(legacy + path, {
        method,
        redirect: "manual",
      });
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(primary + path);
    }
  },
);

it("keeps registry and MCP discovery in sync", async () => {
  const url = primary + "/mcp";
  expect(registry.websiteUrl).toBe(primary);
  expect(registry.version).toBe("1.0.2");
  expect(registry.icons).toEqual([
    { src: primary + "/logo.png", mimeType: "image/png", sizes: ["512x512"] },
  ]);
  expect(registry.description.length).toBeLessThanOrEqual(100);
  expect(registry.remotes).toContainEqual({ type: "streamable-http", url });
  expect(await (await get("/.well-known/mcp.json")).json()).toMatchObject({
    version: registry.version,
    icons: registry.icons,
    url,
  });
});

it.each([legacy, primary])(
  "accepts API and MCP POSTs on %s",
  async (origin) => {
    const send = async (path: string, data: unknown) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(origin + path, {
          method: "POST",
          headers: { origin },
          body: JSON.stringify(data),
        }),
        Object.assign({}, env, { SENTRY_DSN: "" }),
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await send("/api/v1/batch-verify", [sample])).toHaveProperty(
      "proUpgrade",
    );
    expect(
      await send("/mcp", { jsonrpc: "2.0", method: "initialize", id: 1 }),
    ).toMatchObject({ result: { serverInfo: { version: registry.version } } });
  },
);

it.each(samples.slice(0, 2))("valid $cn", (r) =>
  expect(check(r).errors).toEqual([]),
);
it.each(Object.keys(routes))("serves %s", async (p) => {
  const res = await get(p);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain(routes[p][0]);
});
it.each(["DE", "FR", "NO", "CH", "IS", "LI", "ZZ"])("reject %s", (origin) =>
  expect(check({ ...sample, origin }).errors.length).toBeGreaterThan(0),
);
it.each(["US123456", "FR1", "NL123!", "1234"])("bad EORI %s", (eori) =>
  expect(check({ ...sample, eori }).errors.length).toBeGreaterThan(0),
);
it.each(["7318", "73180000", "76150000", "72040000"])("reject CN %s", (cn) =>
  expect(category(cn)).toBeNull(),
);
it.each([
  "25231000",
  "28080000",
  "31021012",
  "31051000",
  "27160000",
  "28041000",
  "72061000",
  "73269098",
  "76169990",
])("accept CN %s", (cn) => expect(category(cn)).toBeTruthy());
it("negative mass", () =>
  expect(check({ ...sample, mass: "-1" }).errors[0].id).toBe("CBAM-10"));
it("strict threshold", () => {
  expect(check({ ...sample, defaultEmissions: "36" }).errors).toEqual([]);
  expect(
    check({ ...sample, period: "2027", defaultEmissions: "36.00001" }).errors[0]
      .message,
  ).toContain("CBAM-DEF-20PCT");
});
it("proof", () =>
  expect(check({ ...sample, carbonPaid: "1" }).errors[0].id).toBe("CBAM-20"));
it("balance", () => {
  expect(check({ ...sample, see: "1.801" }).errors).toEqual([]);
  expect(check({ ...sample, see: "1.80101" }).errors[0].id).toBe("CBAM-22");
});
it("exact round trip", () => {
  const rows = ["0.1", "0.2"].map((mass) => ({
    ...sample,
    mass,
    operator: 'Steel & "Co" <works>',
    direct: mass,
    see: "",
    period: "2027",
  }));
  const { xml, mass, total } = compile(rows);
  expect(xml).toContain("<CBAMDeclaration>");
  expect(mass).toBe("0.3");
  expect(total).toBe("120.3");
  expect(validateXML(xml!)).toEqual(rows);
  expect(() => validateXML(xml!.replace("120.3", "120.4"))).toThrow();
  expect(() => validateXML(xml!.replace("&amp;", "&"))).toThrow();
});
it("parse CSV", () =>
  expect(
    extract(fields.join(",") + "\n" + fields.map((k) => sample[k]).join(",")),
  ).toEqual([sample]));
it("parse JSON", () =>
  expect(extract(JSON.stringify(sample))).toEqual([sample]));
it("parse mill text", () =>
  expect(extract("CN code: 73181588\nNet mass: 100")[0].mass).toBe("100"));
it("prevents duplicate certificate writes", async () => {
  const r = await post("/api/invite", sample);
  const cookie = r.headers.get("set-cookie")!.split(";")[0];
  const path = new URL((await r.json<any>()).url).pathname;
  expect((await get(path + "a")).status).toBe(404);
  const page = await (await get(path)).text();
  expect(page).toContain("Verified with ClearCBAM by PiStack");
  expect(page).not.toContain(sample.eori);
  const endpoint = "/api/v1" + path;
  expect((await post(endpoint, { ...sample, see: "3" })).status).toBe(422);
  const results = await Promise.all([
    post(endpoint, sample),
    post(endpoint, sample),
  ]);
  expect(results.filter((x) => x.ok)).toHaveLength(1);
  expect((await get(path)).status).toBe(410);
  const w = await exports.default.fetch("https://unit.test/api/workspace", {
    headers: { cookie },
  });
  expect((await w.json<any>()).certificates).toEqual([sample]);
  expect(
    (await (await get("/api/workspace")).json<any>()).certificates,
  ).toEqual([]);
});
it("limits exports and AI", async () => {
  const db = env.CBAM_DO.getByName("quota");
  expect(
    await Promise.all([db.reserve(true), db.reserve(true), db.reserve(true)]),
  ).toEqual([true, true, false]);
  expect(
    await Promise.all([db.reserve(false), db.reserve(false), db.reserve(false)]),
  ).toEqual([false, false, false]);
});
const proProduct = "84887905-9d86-48a0-b220-ac946a31dc88";
async function sendPolar(
  key: string,
  signer: Webhook,
  event: object,
  valid = true,
  internal = false,
) {
  const now = new Date();
  const body = JSON.stringify(event);
  const delivery = crypto.randomUUID();
  const sig = signer.sign(delivery, now, body);
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request("https://clearcbam.pistacks.com/api/webhooks/polar", {
      method: "POST",
      body,
      headers: {
        ...(internal ? { "X-PiStack-Internal": "1" } : {}),
        "webhook-id": delivery,
        "webhook-timestamp": String(Math.floor(+now / 1000)),
        "webhook-signature": valid
          ? "v1,invalid v2,ignored,v1,invalid " + sig
          : "invalid",
      },
    }),
    Object.assign({}, env, {
      SENTRY_DSN: "",
      POLAR_PACK29_PRODUCT_ID: "test-pack",
      POLAR_PASS99_PRODUCT_ID: "test-pass99",
      POLAR_WEBHOOK_SECRET: key,
    }),
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

it.each([
  ["subscription.active", false],
  ["order.paid", true],
  ["subscription.created", false],
  ["order.created", false],
] as const)("accepts a standard Checkout Link %s", async (type, paid) => {
  const key = "whsec_" + btoa(crypto.randomUUID());
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const id = crypto.randomUUID();
  try {
    const response = await sendPolar(key, new Webhook(key), {
      type,
      timestamp: new Date().toISOString(),
      data: {
        id,
        product_id: proProduct,
        paid: true, total_amount: 14900,
        status: type === "subscription.active" ? "active" : paid ? "paid" : "incomplete",
        current_period_end: new Date(Date.now() + 86400000).toISOString(),
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      received: true,
      mode: "license_key_activation",
    });
    expect(
      await runDurableObjectAlarm(env.POLAR_LEDGER.getByName("paid:" + id)),
    ).toBe(paid);
    expect(mock).toHaveBeenCalledTimes(paid ? 1 : 0);
    if (paid) {
      const [url, init] = mock.mock.calls[0];
      expect(url).toBe("https://ops.pistacks.com/v1/event");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        stage: "checkout_paid",
        isBot: false,
        context: type,
        order_id: createHash("sha256").update(id).digest("hex"),
        totalAmountCents: 14900,
      });
    }
  } finally {
    mock.mockRestore();
  }
});

it.each([
  ["missing paid", { paid: undefined }],
  ["unpaid", { paid: false }],
  ["string paid", { paid: "true" }],
  ["net only", { total_amount: undefined, net_amount: 2900 }],
  ["zero", { total_amount: 0, net_amount: 2900 }],
  ["negative", { total_amount: -1 }],
  ["fraction", { total_amount: 0.5 }],
  ["unsafe", { total_amount: Number.MAX_SAFE_INTEGER + 1 }],
  ["string cents", { total_amount: "2900" }],
  ["full discount", { subtotal_amount: 2900, discount_amount: 2900 }],
  ["sandbox", { sandbox: true }],
  ["test", { metadata: { isTest: true } }],
  ["preview", { metadata: { environment: "preview" } }],
  ["synthetic", { metadata: { source: "synthetic-run" } }],
  ["internal", { internal: true }],
  ["non-live", { livemode: false }],
  ["internal request", {}],
  ["invalid signature", {}],
  ["created pass", { product_id: "test-pass99" }],
] as const)("never schedules paid telemetry for %s", async (reason, fields) => {
  const key = "whsec_" + btoa(crypto.randomUUID());
  const id = crypto.randomUUID();
  const response = await sendPolar(key, new Webhook(key), {
    type: reason === "created pass" ? "order.created" : "order.paid",
    timestamp: new Date().toISOString(),
    data: { id, product_id: "test-pack", paid: true, total_amount: 2900, ...fields },
  }, reason !== "invalid signature", reason === "internal request");
  expect(response.status).toBe(reason === "invalid signature" ? 401 : 200);
  expect(await runDurableObjectAlarm(env.POLAR_LEDGER.getByName("paid:" + id))).toBe(false);
});

it("rejects unsigned paid evidence before scheduling delivery", async () => {
  const id = crypto.randomUUID();
  const response = await worker.fetch(new Request(primary + "/api/webhooks/polar", {
    method: "POST",
    body: JSON.stringify({
      type: "order.paid", timestamp: new Date().toISOString(),
      data: { id, product_id: proProduct, paid: true, total_amount: 14900 },
    }),
  }), Object.assign({}, env, { POLAR_WEBHOOK_SECRET: crypto.randomUUID() }), createExecutionContext());
  expect(response.status).toBe(401);
  expect(await runDurableObjectAlarm(env.POLAR_LEDGER.getByName("paid:" + id))).toBe(false);
});

it("discards pending legacy deliveries without calling Ops", async () => {
  const ledger = env.POLAR_LEDGER.getByName("paid:" + crypto.randomUUID());
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    await runInDurableObject(ledger, async (_, state) => {
      await state.storage.put("delivery", { attempts: 1, key: "a".repeat(64) });
      await state.storage.setAlarm(Date.now() + 60000);
    });
    expect(await runDurableObjectAlarm(ledger)).toBe(true);
    expect(await runDurableObjectAlarm(ledger)).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  } finally {
    mock.mockRestore();
  }
});

it("maps fresh checkout references back to the paying workspace", async () => {
  const cookie = "cbam=" + crypto.randomUUID().replaceAll("-", "").repeat(2);
  const key = "whsec_" + btoa(crypto.randomUUID());
  const bindings = Object.assign({}, env, {
    POLAR_PACK29_URL: "https://buy.polar.sh/test-pack", POLAR_PACK29_PRODUCT_ID: "test-pack",
    POLAR_PASS99_URL: "https://buy.polar.sh/test-pass99", POLAR_PASS99_PRODUCT_ID: "test-pass99",
  });
  const request = (path: string, body?: object) => worker.fetch(new Request(primary + path, {
    headers: { cookie, "X-PiStack-Internal": "1" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  }), bindings, createExecutionContext());
  const refs = new Set<string>();
  const row = { ...sample, operator: "Custom mill" };
  expect((await request("/api/verify", row)).status).toBe(200);
  for (const path of ["/api/export", "/api/export/bundle", "/api/deliverables/chase"]) {
    const response = await request(path, row);
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      upgrade: { price: "$29", checkoutUrl: primary + "/checkout/pack29" },
      wiseInvoice: { packUrl: primary + "/pricing?wise=pack29#wise" },
      recovery: { pack: expect.stringContaining("order ID"), pro: expect.stringContaining("license key") },
    });
  }
  for (const path of ["annual", "pass99", "pro", "pack29"]) {
    for (let i = 0; i < 2; i++) {
      const response = await request("/checkout/" + path);
      expect(response.status).toBe(307);
      const url = new URL(response.headers.get("location")!);
      expect(url.origin).toBe("https://buy.polar.sh");
      if (path === "annual") expect(url.pathname).toBe("/test-pass99");
      const ref = url.searchParams.get("reference_id")!;
      expect(ref).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      expect(refs.has(ref)).toBe(false);
      refs.add(ref);
    }
  }
  const id = crypto.randomUUID();
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    const response = await sendPolar(key, new Webhook(key), {
      type: "order.paid", timestamp: new Date().toISOString(),
      data: { id, product_id: "test-pack", paid: true, total_amount: 2900,
        metadata: { reference_id: [...refs].at(-1) } },
    });
    expect(response.status).toBe(200);
    expect(await runDurableObjectAlarm(env.POLAR_LEDGER.getByName("paid:" + id))).toBe(true);
    const body = String(mock.mock.calls[0][1]?.body);
    expect(body).not.toContain(id);
    expect(JSON.parse(body)).toMatchObject({
      order_id: createHash("sha256").update(id).digest("hex"), totalAmountCents: 2900,
    });
    const payload = { rows: [row], idempotencyKey: "decl-1-rev-1" };
    const access = async (data = payload) => (await request("/api/export/access", data)).json();
    expect(await access()).toEqual({ available: true });
    expect((await request("/api/deliverables/chase", row)).status).toBe(200);
    mock.mockClear();
    const ctx = createExecutionContext();
    const exported = await worker.fetch(new Request(primary + "/api/export", {
      method: "POST", headers: { cookie }, body: JSON.stringify(payload),
    }), Object.assign({}, bindings, { SENTRY_DSN: "" }), ctx);
    await waitOnExecutionContext(ctx);
    expect(exported.status).toBe(200);
    expect(await access()).toEqual({ available: true });
    expect(await access({ ...payload, rows: [{ ...row, operator: "Another mill" }] }))
      .toMatchObject({ available: false, recovery: { pack: expect.stringContaining("#receipt") } });
    expect(mock.mock.calls.filter(([url]) => url === "https://ops.pistacks.com/v1/ingest")
      .map(([, init]) => JSON.parse(String(init?.body)).stage))
      .toEqual(["real_run", "export_attempt", "export", "own_data_success"]);
  } finally {
    mock.mockRestore();
  }
});

it("accepts raw Polar signatures and ignores other products", async () => {
  const key = "polar_whs_" + crypto.randomUUID();
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    const response = await sendPolar(key, new Webhook(key, { format: "raw" }), {
      type: "subscription.active",
      data: { product_id: "other" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(mock).not.toHaveBeenCalled();
  } finally {
    mock.mockRestore();
  }
});

it("falls back to raw for base64-looking secrets and rejects malformed references", async () => {
  const key = btoa(crypto.randomUUID());
  const response = await sendPolar(key, new Webhook(key, { format: "raw" }), {
    type: "subscription.updated",
    timestamp: new Date().toISOString(),
    data: {
      id: "sub",
      product_id: proProduct,
      metadata: { reference_id: "invalid" },
    },
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Missing billing reference" });
});

it("HMAC subscription, replay and revoke", async () => {
  const key = crypto.randomUUID(),
    ref = "b".repeat(64),
    db = env.CBAM_DO.getByName(ref);
  const send = async (status: string, time: number, valid = true) => {
    return sendPolar(
      key,
      new Webhook(key, { format: "raw" }),
      {
        type: "subscription.updated",
        timestamp: new Date(time).toISOString(),
        data: {
          id: "sub",
          metadata: { reference_id: ref },
          status,
          current_period_end: new Date(time + 86400000).toISOString(),
          product_id: proProduct,
        },
      },
      valid,
    );
  };
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(null, { status: 204 }));
  try {
    const t = Date.now();
    expect((await send("active", t, false)).status).toBe(401);
    await send("trialing", t - 1);
    expect(mock).not.toHaveBeenCalled();
    expect((await send("active", t)).status).toBe(200);
    expect((await db.status()).pro).toBe(true);
    await send("active", t + 1);
    await send("canceled", t + 2);
    await send("active", t);
    expect((await db.status()).pro).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  } finally {
    mock.mockRestore();
  }
});
it.each(["initialize", "tools/list", "tools/call"])(
  "MCP %s",
  async (method) => {
    const r = await post("/mcp", {
      method,
      id: 1,
      jsonrpc: "2.0",
      params: {
        name: "verify_and_compile_cbam_declaration",
        arguments: sample,
      },
    });
    const body = await r.json<any>();
    expect(body.result).toBeDefined();
    if (method === "tools/call") {
      expect(body.result.content[0].text).toContain("QReport");
      expect(JSON.parse(body.result.content[0].text).proUpgrade.price).toBe(
        "$149/mo",
      );
    }
    if (method === "tools/list") {
      const { tools } = body.result;
      expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
        "lookup_cbam_cn_code_rules",
        "verify_and_compile_cbam_declaration",
      ]);
      for (const tool of tools) {
        const lookup = tool.name === "lookup_cbam_cn_code_rules";
        expect(tool.title).toMatch(/\S/);
        expect(tool.annotations).toEqual({
          title: tool.title,
          readOnlyHint: lookup,
          destructiveHint: false,
          idempotentHint: lookup,
          openWorldHint: false,
        });
        const properties = tool.inputSchema.properties;
        expect(Object.keys(properties).sort()).toEqual(
          lookup ? ["cn"] : [...fields].sort(),
        );
        for (const key of Object.keys(properties)) {
          expect(properties[key].description, key).toMatch(/\S/);
        }
      }
    }
  },
);
it("MCP lookup", async () =>
  expect(
    await (
      await post("/mcp", {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "lookup_cbam_cn_code_rules",
          arguments: { cn: "76042100" },
        },
      })
    ).text(),
  ).toContain("Aluminium products"));
it("rejects invalid licenses", async () =>
  expect((await post("/api/license", { key: "bad" })).status).toBe(403));
it("rejects unsigned webhook without a secret", async () =>
  expect((await post("/api/webhooks/polar", {})).status).toBe(401));
it("blocks bad XML and emits no file on invalid rows", async () => {
  expect(
    (await post("/api/extract", { text: "<!DOCTYPE x><x/>" })).status,
  ).toBe(400);
  expect(
    (await (await post("/api/export", samples[2])).json<any>()).xml,
  ).toBeUndefined();
});

it.each([
  ["/aluminum-cn-7604-cbam-calculator", 1],
  ["/india-steel-cbam-emissions-template", 0],
  ["/cement-fertilizer-cbam-validator", 3],
  ["/cn-7318-fasteners-cbam-calculator", 0],
] as const)("publishes %s with a passing preset", async (path, preset) => {
  const url = "https://clearcbam.pistacks.com" + path;
  const html = await (await get(path)).text();
  expect(html).toContain(`rel="canonical" href="${url}"`);
  expect(html).toContain(`data-start="${preset}"`);
  expect(html).toContain(`data-i="${preset}"`);
  expect(check(samples[preset]).errors).toEqual([]);
  expect(html).not.toContain("ops.pistacks.com");
  expect(await (await get("/sitemap.xml")).text()).toContain(
    `<loc>${url}</loc>`,
  );
  expect(await (await get("/llms.txt")).text()).toContain(url);
});

it("offers the same Pro deliverables in the report and failed MCP result", async () => {
  const html = await (await get("/")).text();
  const checkout = html.match(/data-checkout="([^"]+)"/)?.[1];
  expect(checkout).toBe("/checkout/pack29");
  for (const id of ["pro", "batchPro"]) {
    const offer = html.split(`id="${id}"`)[1].split("</section>")[0];
    expect(offer).toContain(
      `data-upgrade-cta="post_run_pro" href="/checkout/pro"`,
    );
    expect(offer).toContain("ClearCBAM Pro · $149/mo");
    expect(offer).toContain("batch CSV declarations");
    expect(offer).toContain("supplier portals");
    expect(offer).toContain("unlimited EU CBAM XML exports");
  }
  const { result } = await (
    await post("/mcp", {
      jsonrpc: "2.0",
      method: "tools/call",
      id: 3,
      params: {
        name: "verify_and_compile_cbam_declaration",
        arguments: samples[2],
      },
    })
  ).json<any>();
  expect(result.isError).toBe(true);
  const { proUpgrade } = JSON.parse(result.content[0].text);
  expect(proUpgrade).toMatchObject({ plan: "ClearCBAM Pro", price: "$149/mo" });
  expect(proUpgrade.checkoutUrl).toBe(primary + "/checkout/pro");
  expect(proUpgrade.deliverables).toEqual([
    expect.stringContaining("verification only"),
    expect.stringContaining("100 AI"),
    expect.stringContaining("/supplier/:token"),
    expect.stringContaining("API access for automated ERP and customs workflows"),
  ]);
  for (const item of proUpgrade.deliverables) expect(html).toContain(item);
  expect(html.match(/Need a lower price\?\s*Tell us what's fair\./gi)?.length ?? 0).toBeLessThanOrEqual(2);
  expect(html).not.toMatch(/\bStreamable HTTP\b/i);
  expect(html).not.toMatch(/\sstyle="/i);
});

it("sends live-only ops events without declaration fields or duplicate rule failures", async () => {
  const events: unknown[] = [];
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, init) => {
      events.push([String(url), JSON.parse(String(init?.body))]);
      return new Response(null, { status: 204 });
    });
  try {
    const send = async (
      path: string,
      data: unknown,
      origin = "https://clearcbam.pistacks.com",
    ) => {
      const ctx = createExecutionContext();
      await worker.fetch(
        new Request(origin + path, {
          method: "POST",
          body: JSON.stringify(data),
        }),
        Object.assign({}, env, { SENTRY_DSN: "" }),
        ctx,
      );
      await waitOnExecutionContext(ctx);
    };
    await send("/api/verify", sample, "https://unit.test");
    expect(events).toEqual([]);
    await send("/api/verify", sample);
    await send("/api/export", [samples[2], samples[2]]);
    await send("/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "lookup_cbam_cn_code_rules",
        arguments: { cn: sample.cn },
      },
    });
    const ingest = "https://ops.pistacks.com/v1/ingest";
    const funnel = { app: "clearcbam", kind: "funnel" };
    expect(events).toEqual([
      [
        ingest,
        {
          ...funnel,
          stage: "sample_run",
          route: "/api/verify",
          context: "api direct sample-0 pass",
        },
      ],
      [
        ingest,
        {
          ...funnel,
          stage: "sample_run",
          route: "/api/export",
          context: "api direct samples fail",
        },
      ],
      [
        ingest,
        {
          app: "clearcbam",
          kind: "friction",
          category: "verifier_fail",
          rule: "CBAM-18",
          message: check(samples[2]).errors[0].message,
          route: "/api/export",
          context: "api direct samples fail",
        },
      ],
      [
        ingest,
        {
          ...funnel,
          stage: "mcp_call",
          toolName: "lookup_cbam_cn_code_rules",
          clientInfo: { name: "unknown" },
          route: "/mcp",
          context: "lookup_cbam_cn_code_rules",
        },
      ],
    ]);
  } finally {
    mock.mockRestore();
  }
});

const batchPath = "/api/v1/batch-verify";
const csvBatch = (body: string) =>
  exports.default.fetch("https://unit.test" + batchPath, {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8" },
    body,
  });
it("checks independent shipments and totals all rows including flagged rows", async () => {
  const bad = {
    ...samples[2],
    eori: "US",
    period: "2027",
    cn: "7318",
    see: "4",
  };
  const response = await post(batchPath, [sample, bad]);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    results: [
      {
        row: 1,
        cn: sample.cn,
        intensity: "1.8",
        intensityUnit: "tCO2e/t",
        errors: [],
      },
      {
        row: 2,
        ...check(bad),
        errors: expect.arrayContaining([
          expect.objectContaining({ id: "CBAM-01" }),
          expect.objectContaining({ id: "CBAM-06" }),
          expect.objectContaining({ id: "CBAM-07" }),
          expect.objectContaining({
            message: expect.stringContaining("CBAM-DEF-20PCT"),
          }),
          expect.objectContaining({ id: "CBAM-22" }),
        ]),
      },
    ],
    flagged: 1,
    total: "360",
    unit: "tCO2e",
    proUpgrade: {
      checkoutUrl: primary + "/checkout/pro",
      price: "$149/mo",
      deliverables: expect.arrayContaining([expect.stringContaining("XML")]),
    },
  });
});
it("parses quoted CSV and sums decimals exactly", async () => {
  const header =
    "eori,period,origin,cn,installation,operator,mass,direct,electricity,gridFactor";
  const row = 'NL123456789,2026,IN,73181588,IN-PN-042,"Mill, Ltd",1,';
  const response = await csvBatch(
    [header, row + "0.1,0,0", row + "0.2,0,0"].join("\r\n"),
  );
  expect(await response.json()).toMatchObject({ flagged: 0, total: "0.3" });
});
it("limits both batch formats to 1–25 records", async () => {
  expect((await post(batchPath, Array(25).fill(sample))).status).toBe(200);
  for (const invalid of [[], [null], sample, Array(26).fill(sample)])
    expect((await post(batchPath, invalid)).status).toBe(400);
  for (const invalid of [
    "",
    "unknown\n123",
    "cn,mass\n123",
    "cn\n" + "73181588\n".repeat(26),
  ])
    expect((await csvBatch(invalid)).status).toBe(400);
});
it("serves the broker license via GET and HEAD and lists it for discovery", async () => {
  const path = "/b2b-customs-api";
  const head = await exports.default.fetch("https://unit.test" + path, {
    method: "HEAD",
  });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-type")).toContain("text/html");
  const response = await get(path);
  expect(response.status).toBe(200);
  const html = await response.text();
  for (const value of [
    'href="https://hub.pistacks.com"',
    "mailto:hello@pistacks.com",
    "Free 50-declaration pilot",
    "/checkout/pro",
    batchPath,
    "https://clearcbam.pistacks.com/mcp",
    "/supplier/:token",
  ])
    expect(html).toContain(value);
  for (const file of ["/sitemap.xml", "/llms.txt"])
    expect(await (await get(file)).text()).toContain(
      "https://clearcbam.pistacks.com" + path,
    );
  const home = await (await get("/")).text();
  expect(home).toContain('href="/b2b-customs-api"');
  expect(home).toContain('data-ops-upgrade="batch-verify"');
});

it.each(["GET", "HEAD"])(
  "serves health and rejects webhook %s without cookies",
  async (method) => {
    for (const host of [primary, legacy, "https://cbam.pistacks.com"]) {
      for (const path of [
        "/health",
        "/.well-known/mcp/server-card.json",
        "/api/webhooks/polar",
      ]) {
        const res = await exports.default.fetch(host + path, { method });
        expect(res.status).toBe(path.includes("webhooks") ? 405 : 200);
        expect(res.headers.has("set-cookie")).toBe(false);
      }
    }
  },
);

it("caps streamed Polar bytes before signature verification", async () => {
  for (const extra of [0, 1]) {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(256 * 1024 - 1));
        controller.enqueue(new Uint8Array(1 + extra));
        controller.close();
      },
    });
    const req = new Request(primary + "/api/webhooks/polar", {
      method: "POST",
      body,
    });
    expect(req.headers.has("content-length")).toBe(false);
    expect(
      (await worker.fetch(req, env, createExecutionContext())).status,
    ).toBe(extra ? 413 : 401);
  }
});

it("rejects correctly signed messages outside the tolerance without exposing secrets", async () => {
  const key = "polar_whs_" + crypto.randomUUID();
  const signer = new Webhook(key, { format: "raw" });
  for (const delta of [-600, 600]) {
    const date = new Date(Date.now() + delta * 1000);
    const res = await worker.fetch(
      new Request(primary + "/api/webhooks/polar", {
        method: "POST",
        body: "{}",
        headers: {
          "webhook-id": "msg",
          "webhook-timestamp": String(Math.floor(+date / 1000)),
          "webhook-signature": signer.sign("msg", date, "{}"),
        },
      }),
      { ...env, POLAR_WEBHOOK_SECRET: key },
      createExecutionContext(),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid signature" });
  }
});

it("serializes sub-millisecond changes, linked refunds and stale retries", async () => {
  const key = "polar_whs_" + crypto.randomUUID(),
    signer = new Webhook(key, { format: "raw" });
  const ref = "c".repeat(64),
    db = env.CBAM_DO.getByName(ref);
  const send = async (
    type: string,
    fraction: string,
    product = proProduct,
    orderId = "order1",
  ) => {
    const order = type.startsWith("order.");
    const res = await sendPolar(key, signer, {
      type,
      timestamp: "2026-12-01T01:00:00." + fraction + "Z",
      data: {
        id: order ? orderId : "sub1",
        created_at: orderId === "older" ? "2026-11-01T00:00:00Z" : undefined,
        subscription_id: order ? "sub1" : undefined,
        product_id: product,
        status: "trialing",
        current_period_end: new Date(Date.now() + 86400000).toISOString(),
        metadata: order ? {} : { reference_id: ref },
      },
    });
    expect(res.status).toBe(200);
    return (await db.status()).pro;
  };
  expect(await send("subscription.revoked", "111111")).toBe(false);
  expect(await send("subscription.updated", "111112", "foreign")).toBe(false);
  expect(await send("subscription.updated", "111112")).toBe(true);
  expect(await send("subscription.revoked", "111110")).toBe(true);
  expect(await send("order.paid", "111113")).toBe(true);
  expect(await send("order.refunded", "111114")).toBe(false);
  expect(await send("subscription.updated", "111114")).toBe(false);
  expect(await send("subscription.updated", "111113")).toBe(false);
  expect(await send("subscription.updated", "111115")).toBe(false);
  expect(await send("order.paid", "111116")).toBe(false);
  expect(await send("order.paid", "111117", proProduct, "renewal")).toBe(true);
  expect(await send("order.refunded", "111118", proProduct, "older")).toBe(
    true,
  );
  expect(await send("order.refunded", "111119", proProduct, "renewal")).toBe(
    false,
  );
});

it("preserves legacy millisecond revocations and rejects stale workspace projections", async () => {
  const db = env.CBAM_DO.getByName("migration");
  const time = Date.now(),
    end = time + 86400000;
  await db.billing("old", time, 0);
  await db.polarBilling("old", 1, time * 1000 + 999, end, false);
  expect((await db.status()).pro).toBe(false);
  await db.polarBilling("old", 3, time * 1000 + 1000, end, false);
  await db.polarBilling("old", 2, time * 1000 + 1000, 0, false);
  expect((await db.status()).pro).toBe(true);
});

it("accepts literal prefixed and UTF-8 keys for unhandled signed events", async () => {
  for (const key of [
    "whsec_" + btoa(crypto.randomUUID()),
    "clé-" + crypto.randomUUID(),
  ]) {
    const signer = new Webhook(new TextEncoder().encode(key), {
      format: "raw",
    });
    expect(
      (await sendPolar(key, signer, { type: "customer.updated" })).status,
    ).toBe(200);
  }
});

it("deduplicates concurrent paid orders and retries independently of workspace access", async () => {
  const key = "whsec_" + btoa(crypto.randomUUID());
  const signer = new Webhook(key);
  const ref = "d".repeat(64);
  const sub = crypto.randomUUID();
  const order = crypto.randomUUID();
  const send = (id: string, type = "order.paid") =>
    sendPolar(key, signer, {
      type,
      timestamp: new Date().toISOString(),
      data: {
        id,
        subscription_id: sub,
        product_id: proProduct,
        metadata: { reference_id: ref },
        paid: true, total_amount: 14900,
        status: type === "order.paid" ? "paid" : "active",
        current_period_end: new Date(Date.now() + 86400000).toISOString(),
      },
    });
  const cancel = vi.fn();
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), { status: 302 }),
    )
    .mockImplementation(async () => new Response(null, { status: 202 }));
  try {
    expect((await send(sub, "subscription.active")).status).toBe(200);
    const responses = await Promise.all([send(order), send(order)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const ledger = env.POLAR_LEDGER.getByName("paid:" + order);
    expect(mock).not.toHaveBeenCalled();
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await runDurableObjectAlarm(ledger)).toBe(true);
      expect(mock).toHaveBeenCalledTimes(attempt);
      expect((await env.CBAM_DO.getByName(ref).status()).pro).toBe(true);
      expect((await send(order)).status).toBe(200);
    }
    expect(cancel).toHaveBeenCalledOnce();
    expect(mock.mock.calls[2][1]?.redirect).toBe("manual");
    expect(await runDurableObjectAlarm(ledger)).toBe(false);
    const renewal = crypto.randomUUID();
    expect((await send(renewal)).status).toBe(200);
    expect(
      await runDurableObjectAlarm(
        env.POLAR_LEDGER.getByName("paid:" + renewal),
      ),
    ).toBe(true);
    expect(mock).toHaveBeenCalledTimes(5);
    for (const [index, [, init]] of mock.mock.calls.entries()) {
      const id = index < 4 ? order : renewal;
      expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(
        createHash("sha256").update(id).digest("hex"),
      );
      expect(JSON.parse(String(init?.body))).toMatchObject({
        stage: "checkout_paid",
        isBot: false,
      });
    }
  } finally {
    mock.mockRestore();
  }
});

it.each(["/checkout", "/api/checkout"])(
  "redirects %s to the configured checkout only",
  async (prefix) => {
    for (const path of ["/pro", "/polar", "/monthly", "/pro-monthly/"]) {
      const r = await exports.default.fetch(
        "https://unit.test" +
          prefix +
          path +
          "?reference_id=bad&url=https://example.org",
        { redirect: "manual" },
      );
      expect(r.status).toBe(307);
      expect(r.headers.get("location")?.split("?")[0]).toBe(
        env.POLAR_CHECKOUT_URL,
      );
      expect(r.headers.get("location")).toMatch(/\?reference_id=[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      expect(r.headers.get("cache-control")).toContain("no-store");
    }
  },
);

it("enables the beacon on both live origins only", async () => {
  for (const host of [
    primary,
    "https://cbam.pistacks.com",
    primary + "/?internal=1",
    "https://unit.test",
  ]) {
    const html = await (
      await worker.fetch(
        new Request(host),
        Object.assign({}, env, { SENTRY_DSN: "" }),
        createExecutionContext(),
      )
    ).text();
    expect(html).toContain('<form id="declarationForm">');
    expect(html).toContain('<div id="singlePanel" inert>');
    expect(html).toContain('id="export" disabled>');
    expect(html).toMatch(/src="\/app\.js\?v=\d+"/);
    expect(html.includes("ops.pistacks.com/beacon.js")).toBe(
      host !== "https://unit.test" && !host.includes("?internal=1"),
    );
  }
});

it("attributes MCP requests independently of sample, validation and payment outcomes", async () => {
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  try {
    const expectedTools: string[] = [];
    const send = async (
      method: string,
      args: unknown,
      name = "lookup_cbam_cn_code_rules",
    ) => {
      expectedTools.push(method === "tools/call" ? name : method);
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(primary + "/mcp", {
          method: "POST",
          headers: { "cf-connecting-ip": "192.0.2.232" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 7,
            method,
            params: { name, arguments: args },
          }),
        }),
        Object.assign({}, env, { SENTRY_DSN: "" }),
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res.json<any>();
    };
    const upgrade = {
      price: "$29", autoRenew: false,
      pass: { price: "$99", exports: 12, expiresDays: 365, autoRenew: false },
      pro: {price: "$149/mo"},
      freeTier: { exportsPerMonth: 0 },
      checkoutUrl: primary + "/checkout/pack29",
      wiseInvoice: { api: primary + "/api/v1/lead", label: "Wise B2B invoice", packUrl: primary + "/pricing?wise=pack29#wise" },
    };
    const listing = (await send("tools/list", {})).result;
    const offer = listing._meta.upgrade;
    expect(offer).toMatchObject(upgrade);
    expect(offer.pro.checkoutUrl).toBe(primary + "/checkout/pro");
    expect((await send("initialize", {})).result._meta.upgrade).toEqual(offer);
    for (const tool of listing.tools) {
      expect(tool._meta.upgrade).toEqual(offer);
      for (const text of [
        "$29 One-Time CBAM Filing Pack",
        "One EU Registry XML declaration export (XML, CSV and audit JSON)",
        "No expiry. No auto-renewal.",
        primary + "/checkout/pack29",
        "$99 Annual Importer Pass",
        "12 EU Registry XML declaration exports",
        "Zero auto-renewal.",
        primary + "/checkout/pass99",
        "ClearCBAM Pro ($149/mo)",
        "unlimited quarterly and annual CBAM XML draft exports",
        "100 AI mill-sheet extraction attempts/month",
        "unlimited single-use supplier portal links",
        primary + "/checkout/pro",
        "0 free exports",
        "Wise B2B invoice",
        primary + "/api/v1/lead",
        "Polar checkout or order ID",
        "Authorization: Bearer <key>",
      ]) expect(tool.description).toContain(text);
      expect(tool.description.indexOf("$29")).toBeLessThan(tool.description.indexOf("$99"));
      expect(tool.description.indexOf("$99")).toBeLessThan(tool.description.indexOf("$149"));
    }
    for (const args of [
      null,
      [],
      {},
      { probe: true },
      { cn: "" },
      { cn: "test" },
      { cn: "00000000" },
      { cn: "12345678" },
    ]) {
      expect((await send("tools/call", args)).error).toMatchObject({
        code: -32602,
        data: {
          repairHint: expect.any(String),
          upgrade,
          _meta: { upgrade, repairHint: expect.any(String) },
        },
      });
    }
    for (const name of ["unknown", "verify_and_compile_cbam_declaration"])
      expect((await send("tools/call", { report: {} }, name)).error.code).toBe(
        -32602,
      );
    for (const args of [
      { goods: [] },
      [null],
      { cn: "12345678", eori: "test", mass: "0" },
    ]) {
      const bad = await send(
        "tools/call",
        args,
        "verify_and_compile_cbam_declaration",
      );
      expect(bad.error.code).toBe(-32602);
      expect(bad.error.data.repairHint).toContain(primary + "/checkout/pro");
    }
    const compiled = await send("tools/call", sample, "verify_and_compile_cbam_declaration");
    expect(compiled.result._meta.upgrade).toEqual(offer);
    const calls = mock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(calls.map(event => event.toolName)).toEqual(expectedTools);
    expect(calls.every(event => event.stage === "mcp_call")).toBe(true);
    mock.mockClear();
    expect(
      (await send("tools/call", { cn: "76042100" })).result._meta,
    ).toMatchObject({ upgrade, repairHint: expect.any(String) });
    expect(mock).toHaveBeenCalledTimes(1);
    const locked = (
      await send(
        "tools/call",
        { ...sample, operator: "Custom mill" },
        "verify_and_compile_cbam_declaration",
      )
    ).result;
    expect(locked.isError).toBe(true);
    expect(locked._meta).toMatchObject({ upgrade, repairHint: expect.stringContaining("Bearer") });
    const payload = JSON.parse(locked.content[0].text);
    expect(payload.status).toBe(402);
    expect(payload.results).toHaveLength(1);
    expect(payload).not.toHaveProperty("xml");
    const events = mock.mock.calls
      .filter(([url]) => url === "https://ops.pistacks.com/v1/ingest")
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(events.map(event => event.stage)).toEqual(["mcp_call", "mcp_call", "real_run", "export_attempt"]);
    expect(events[1].toolName).toBe("verify_and_compile_cbam_declaration");
  } finally {
    mock.mockRestore();
  }
});

it.each([
  "order.refunded",
  "subscription.revoked",
  "benefit_grant.revoked",
  "expired",
])(
  "enforces %s across bearer lookup, exports, MCP and activated cookies",
  async (terminal) => {
    const key = crypto.randomUUID(),
      signer = new Webhook(key, { format: "raw" });
    const licenseId = crypto.randomUUID(),
      sub = crypto.randomUUID(),
      order = crypto.randomUUID(),
      grant = crypto.randomUUID();
    const benefit_id = "cfa18e50-f46a-4092-a4e5-80e40c54fc00",
      organization_id = "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab";
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) =>
        String(url).startsWith("https://api.polar.sh/")
          ? Response.json({
              id: licenseId,
              status: "granted",
              benefit_id,
              organization_id,
            })
          : new Response(),
      );
    try {
      const now = Date.now();
      const send = async (type: string, n: number, extra: object = {}) => {
        const isGrant = type.startsWith("benefit_"),
          isOrder = type.startsWith("order.");
        const data = {
          id: isGrant ? grant : isOrder ? order : sub,
          subscription_id: sub,
          product_id: isGrant ? undefined : proProduct,
          benefit_id,
          benefit: { organization_id },
          is_granted: true,
          is_revoked: false,
          properties: { license_key_id: licenseId },
          status: "active",
          current_period_end: new Date(now + 86400000).toISOString(),
          ...extra,
        };
        expect(
          (
            await sendPolar(key, signer, {
              type,
              timestamp: new Date(now + n).toISOString(),
              data,
            })
          ).status,
        ).toBe(200);
      };
      const token = "CBAM" + licenseId;
      const request = async (
        path = "/api/v1/entitlement",
        data: unknown = {},
      ) =>
        worker.fetch(
          new Request("https://unit.test" + path, {
            method: "POST",
            headers: { authorization: "Bearer " + token },
            body: JSON.stringify(data),
          }),
          env,
          createExecutionContext(),
        );
      await send("subscription.active", -3);
      await send("benefit_grant.created", -2, {
        benefit: { organization_id: "foreign" },
      });
      expect((await request()).status).toBe(401);
      await send("subscription.revoked", -1);
      await send("benefit_grant.created", 0);
      await send("subscription.active", 1, { product_id: "other" });
      expect((await request()).status).toBe(401);
      await send("subscription.active", 2);
      await send("order.paid", 3);
      await send("order.refunded", 4, { status: "partially_refunded" });
      expect(await (await request()).json()).toEqual({
        pro: true,
        plan: "pro",
      });
      const activated = await post("/api/license", { key: token });
      expect(activated.status).toBe(200);
      const cookie = activated.headers.get("set-cookie")!.split(";")[0];
      const status = async () =>
        (
          await exports.default.fetch("https://unit.test/api/workspace", {
            headers: { cookie },
          })
        ).json<any>();
      expect((await status()).pro).toBe(true);
      const custom = { ...sample, operator: "Independent mill" };
      for (let i = 0; i < 3; i++)
        expect((await request("/api/export", custom)).status).toBe(200);
      const call = {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "verify_and_compile_cbam_declaration",
          arguments: custom,
        },
      };
      expect(
        (await (await request("/mcp", call)).json<any>()).result.isError,
      ).toBe(false);
      if (terminal === "expired")
        await send("subscription.updated", 6, {
          current_period_end: new Date(now - 1000).toISOString(),
        });
      else await send(terminal, 6);
      await send("benefit_grant.created", 0);
      await send("subscription.active", 1);
      expect((await status()).pro).toBe(false);
      expect((await request()).status).toBe(401);
      expect((await request("/api/export", sample)).status).toBe(401);
      expect((await request("/mcp", call)).status).toBe(401);
    } finally {
      mock.mockRestore();
    }
  },
);

it("does not share a projected subscription with anonymous MCP clients", async () => {
  const db = env.CBAM_DO.getByName("network-quota");
  await db.polarBilling("sub", 1, Date.now() * 1000, Date.now() + 60000, true);
  expect(await db.reserve(false, true)).toBe(false);
  expect(await db.reserve()).toBe(true);
});

// Verbatim lines (outer spacing removed) from the EN 10204 reports at
// https://nst.no/dokumenter/sertifikater/{manufacturing-number}.pdf
const certificateHeader = `Inspection Certificate
Hikari Plant
According to EN 10204,type 3.1
Nippon Steel & Sumikin Welding Co.,Ltd.
Certified Material Test Report`;
const signature = "Certified by        TADAMI ASHIDATE";
it.each([
  ["1Z732DP960：       19,312.5 kg", ["1Z732DP960"], ["19.3125"]],
  [
    "1U252EP960： 16,287.5 kg\n1U482EP960： 2,287.5 kg",
    ["1U252EP960", "1U482EP960"],
    ["16.2875", "2.2875"],
  ],
  [
    "1V282EP960：          1,687.5 kg\n1V482EP960：            737.5 kg",
    ["1V282EP960", "1V482EP960"],
    ["1.6875", "0.7375"],
  ],
] as const)(
  "extracts all mill lots without assuming emissions for %s",
  async (table, lots, masses) => {
    const response = await post("/api/extract", {
      text: [certificateHeader, "Net Weight", table, signature].join("\n"),
    });
    expect(response.status).toBe(200);
    const result = await response.json<{
      rows: Row[];
      lots: string[];
      plant: string;
    }>();
    expect(result.lots).toEqual(lots);
    expect(result.plant).toBe("Hikari Plant");
    expect(result.rows.map((r) => r.mass)).toEqual(masses);
    for (const row of result.rows) {
      expect(row.operator).toBe("Nippon Steel & Sumikin Welding Co.,Ltd.");
      for (const field of fields)
        if (field !== "operator" && field !== "mass")
          expect(row[field]).toBe("");
    }
    expect(compile(result.rows).xml).toBeUndefined();
  },
);
it("does not partially import a duplicate lot or truncated weight table", async () => {
  const lot = "1Z732DP960：       19,312.5 kg";
  for (const tail of [[lot, signature], []]) {
    const text = [certificateHeader, "Net Weight", lot, ...tail].join("\n");
    expect((await post("/api/extract", { text })).status).toBe(400);
  }
});

it.each(["clearcbam", "cbam"])("restores a paid pack to the initiating %s workspace", async host => {
  const origin = "https://" + host + ".pistacks.com";
  const other = host === "cbam" ? primary : "https://cbam.pistacks.com";
  const ctx = createExecutionContext();
  const bindings = Object.assign({}, env, {
    SENTRY_DSN: "", POLAR_PACK29_URL: "https://buy.polar.sh/test-pack",
    POLAR_PACK29_PRODUCT_ID: "test-pack",
  });
  const start = await worker.fetch(new Request(origin + "/checkout/pack29?internal=1", {
    headers: { "sec-fetch-mode": "navigate", "sec-fetch-user": "?1" },
  }), bindings, ctx);
  await waitOnExecutionContext(ctx);
  expect(start.status).toBe(307);
  const cookies = start.headers.getSetCookie().map(value => value.split(";")[0]);
  const cookie = cookies.find(value => value.startsWith("cbam="))!;
  const marker = cookies.find(value => value.startsWith("__Secure-clearcbam_return="))!;
  const post = (path: string, data: object) => exports.default.fetch(origin + "/api/" + path + "?internal=1", {
    method: "POST", headers: { cookie }, body: JSON.stringify(data),
  });
  const submit = () => post("export", { ...sample, operator: "Filing mill" });
  expect((await submit()).status).toBe(402);
  const checkout_id = crypto.randomUUID();
  const returned = await exports.default.fetch(other + "/?checkout=success&checkout_id=" + checkout_id, {
    redirect: "manual", headers: { cookie: marker },
  });
  const location = new URL(returned.headers.get("location")!);
  expect(location.href).toBe(origin + "/?checkout=success#pack=" + checkout_id);
  const restore = async () => (await post("pack", { id: location.hash.slice(6) })).json();
  expect(await restore()).toEqual({ available: false });
  // A delayed webhook without workspace metadata must still support receipt recovery.
  const key = btoa(crypto.randomUUID());
  const paid = await sendPolar(key, new Webhook(key, { format: "raw" }), {
    type: "order.paid", timestamp: new Date().toISOString(),
    data: { id: crypto.randomUUID(), checkout_id, product_id: "test-pack" },
  });
  expect(paid.status).toBe(200);
  expect(await restore()).toEqual({ available: true, credits: 1, plan: "pack29" });
  expect((await submit()).status).toBe(200);
  expect((await submit()).status).toBe(402);
});

it("spends one pack atomically across hosts, with terminal refunds and no Pro privileges", async () => {
  const key = btoa(crypto.randomUUID());
  const signer = new Webhook(key, { format: "raw" });
  const checkout_id = crypto.randomUUID();
  const id = crypto.randomUUID();
  const deliver = (type: string, extra = {}) =>
    sendPolar(key, signer, {
      type, timestamp: new Date().toISOString(),
      data: { id, checkout_id, product_id: "test-pack", ...extra },
    });
  const clients = ["clearcbam", "cbam"].map(host => {
    const cookie = "cbam=" + crypto.randomUUID().replaceAll("-", "").repeat(2);
    return (path: string, data: object) => exports.default.fetch(
      "https://" + host + ".pistacks.com/api/" + path + "?internal=1",
      { method: "POST", body: JSON.stringify(data), headers: { cookie } },
    );
  });
  const recover = async (receipt: string, i = 0) =>
    (await clients[i]("pack", { id: receipt })).json<any>();
  const submit = (i: number) => clients[i]("export", { ...sample, operator: "Filing mill" });
  for (const i of [0, 1]) {
    expect((await submit(i)).status).toBe(402);
  }
  await deliver("order.created");
  await deliver("order.paid", { product_id: "other" });
  await deliver("order.paid", { subscription_id: "sub" });
  await deliver("order.paid", { product: { organization_id: "other" } });
  expect(await recover(id)).toEqual({ available: false });
  expect((await deliver("order.paid")).status).toBe(200);
  await deliver("order.created");
  expect(await recover(checkout_id)).toEqual({ available: true, credits: 1, plan: "pack29" });
  expect(await recover(id, 1)).toEqual({ available: true, credits: 1, plan: "pack29" });
  const results = await Promise.all([submit(0), submit(1)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 402]);
  await deliver("order.paid");
  expect(await recover(id)).toEqual({ available: false });
  expect((await submit(0)).status).toBe(402);
  const second = { id: crypto.randomUUID(), checkout_id: crypto.randomUUID() };
  await deliver("order.paid", second);
  expect(await recover(second.id)).toEqual({ available: true, credits: 1, plan: "pack29" });
  await deliver("order.refunded", { ...second, status: "partially_refunded" });
  expect(await recover(second.id)).toEqual({ available: true, credits: 1, plan: "pack29" });
  await deliver("order.refunded", second);
  await deliver("order.paid", second);
  expect((await submit(0)).status).toBe(402);
  expect(await recover(second.checkout_id)).toEqual({ available: false });
});

it("grants 12 expiring credits for $99 Annual Importer Pass idempotently with refund & expiry enforcement", async () => {
  const key = btoa(crypto.randomUUID());
  const signer = new Webhook(key, { format: "raw" });
  const id = crypto.randomUUID();
  const checkout_id = crypto.randomUUID();
  const deliver = (type: string, extra = {}) =>
    sendPolar(key, signer, {
      type,
      timestamp: new Date().toISOString(),
      data: { id, checkout_id, product_id: "test-pass99", ...extra },
    });
  const cookie = "cbam=" + crypto.randomUUID().replaceAll("-", "").repeat(2);
  const callApi = (path: string, data: object) =>
    exports.default.fetch(
      "https://clearcbam.pistacks.com/api/" + path + "?internal=1",
      { method: "POST", body: JSON.stringify(data), headers: { cookie } },
    );
  const submit = () => callApi("export", { ...sample, operator: "Annual mill" });
  // Unpaid order.created must NOT grant credits
  expect((await deliver("order.created", { paid: false, status: "pending" })).status).toBe(200);
  expect(await (await callApi("pack", { id })).json<any>()).toEqual({ available: false });
  // Paid order.created grants 12 credits expiring in ~365 days
  expect((await deliver("order.created", { paid: true, status: "paid" })).status).toBe(200);
  const recovered = await (await callApi("pack", { id: checkout_id })).json<any>();
  expect(recovered).toMatchObject({ available: true, credits: 12, plan: "pass99" });
  expect(recovered.expiresAt).toBeGreaterThan(Date.now() + 360 * 86400 * 1000);
  // Spend 2 credits
  expect((await submit()).status).toBe(200);
  expect((await submit()).status).toBe(200);
  // Duplicate order.paid & order.created replay must NOT reset remaining credits
  expect((await deliver("order.paid", { paid: true, status: "paid" })).status).toBe(200);
  expect((await deliver("order.created", { paid: true, status: "paid" })).status).toBe(200);
  expect(await (await callApi("pack", { id })).json<any>()).toMatchObject({
    available: true,
    credits: 10,
  });
  // Spend remaining 10 credits; 13th must 402
  for (let i = 0; i < 10; i++) expect((await submit()).status).toBe(200);
  expect((await submit()).status).toBe(402);
  // Second pass: partial refund preserves, full refund revokes
  const second = { id: crypto.randomUUID(), checkout_id: crypto.randomUUID() };
  expect((await deliver("order.created", { ...second, paid: true, status: "paid" })).status).toBe(200);
  await deliver("order.refunded", { ...second, status: "partially_refunded" });
  expect(await (await callApi("pack", { id: second.id })).json<any>()).toMatchObject({
    available: true,
    credits: 12,
  });
  await deliver("order.refunded", second);
  expect(await (await callApi("pack", { id: second.checkout_id })).json<any>()).toEqual({
    available: false,
  });
  expect((await submit()).status).toBe(402);
  // Expiry enforcement via PolarLedger TTL
  const expiredLedger = env.POLAR_LEDGER.getByName("pack:" + crypto.randomUUID());
  await expiredLedger.updatePack("paid", 12, 1);
  await new Promise((r) => setTimeout(r, 15));
  expect(await expiredLedger.packBalance()).toEqual({ available: 0 });
  expect(await expiredLedger.spendPack()).toBe(false);
});

it("contains no banned marketing jargon on public pages or MCP tools", async () => {
  const banned = [
    /\bworkbench\b/i,
    /\bdeterministic\b/i,
    /\bnon-summing\b/i,
    /\bSocrata\b/i,
    /\bstrictly unbundled\b/i,
    /\bevidence graph\b/i,
    /\bdiscrepancy sheet\b/i,
    /\bco-pilot\b/i,
  ];
  for (const path of ["/", "/pricing", "/b2b-customs-api", "/docs"]) {
    const html = await (await get(path)).text();
    for (const pattern of banned) expect(html, `${path} matched ${pattern}`).not.toMatch(pattern);
  }
  const listing = await (
    await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })
  ).text();
  for (const pattern of banned) expect(listing, `mcp matched ${pattern}`).not.toMatch(pattern);
});

it("reproduces the 15 import rules for a weight-only mill certificate", async () => {
  const text = [certificateHeader, "Net Weight", "LOT123: 1250 kg", signature].join("\n");
  const body = new FormData();
  body.append("text", text);
  const intake = await exports.default.fetch("https://unit.test/api/intake", { method: "POST", body });
  expect(intake.status).toBe(200);
  const { report } = await intake.json<{ report: { items: { row: Row }[] } }>();
  const response = await post("/api/verify", { rows: report.items.map(i => i.row) });
  const data = await response.json<{ results: ReturnType<typeof check>[]; repairHint: string }>();
  expect(data.results[0].errors.map(e => Number(e.id.slice(-2)))).toEqual(
    [1, 2, 3, 4, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 19],
  );
  expect(data.repairHint).toContain("Only operator and mass");
  expect(data.repairHint).toContain("$29 One-Time Filing Pack");
  expect(data.repairHint).toContain("Wise B2B");
});

it("explains how to repair invalid verification requests and rule failures", async () => {
  for (const response of [
    await exports.default.fetch("https://unit.test/api/verify", { method: "POST", body: "{" }),
    await post("/api/verify", { rows: [] }),
    await post("/api/verify", { rows: sample }),
    await post("/api/verify", { ...sample, direct: "" }),
  ]) {
    const { repairHint } = await response.json<{ repairHint: string }>();
    expect(repairHint).toContain(response.ok ? "CBAM-11" : "POST JSON");
    expect(repairHint).toContain("$29 One-Time Filing Pack");
    expect(repairHint).toContain("/checkout/pack29");
    expect(repairHint).toContain("Wise B2B");
    expect(repairHint).toContain("/api/v1/lead");
  }
});
