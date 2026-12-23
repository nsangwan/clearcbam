import { describe, expect, it } from "vitest";
import { exports } from "cloudflare:workers";
import registry from "../server.json";
import { sample } from "../src/verifier";

const primary = "https://clearcbam.pistacks.com";

async function mcpCall(name: string, args: unknown, ip = "198.51.100.77") {
  const res = await exports.default.fetch("https://unit.test/mcp", {
    method: "POST",
    headers: { "cf-connecting-ip": ip },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  return res.json<any>();
}

describe("MCP discovery and conversion surfaces", () => {
  it("serves GET, HEAD, and OPTIONS /.well-known/mcp/server-card.json", async () => {
    const getRes = await exports.default.fetch(
      "https://unit.test/.well-known/mcp/server-card.json",
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-type")).toContain("application/json");
    expect(getRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(getRes.headers.get("set-cookie")).toBeNull();
    expect(getRes.headers.get("cache-control")).toContain("public");

    const card = await getRes.json<any>();
    expect(card.serverInfo).toMatchObject({
      name: registry.name,
      title: "ClearCBAM",
      version: registry.version,
      websiteUrl: primary,
    });
    expect(card.mcpEndpoint).toBe(primary + "/mcp");
    expect(card.transport).toEqual({
      type: "streamable-http",
      endpoint: primary + "/mcp",
    });
    expect(card.discovery).toEqual({
      mcpManifest: primary + "/.well-known/mcp.json",
      serverCard: primary + "/.well-known/mcp/server-card.json",
      llmsTxt: primary + "/llms.txt",
    });
    expect(card.pricing).toMatchObject({
      proPlan: "ClearCBAM Pro ($149/mo)",
      pricingUrl: primary + "/pricing",
      checkoutUrl: "https://clearcbam.pistacks.com/checkout/pack29",
      wiseInvoiceUrl: primary + "/pricing",
      wiseInvoiceApi: primary + "/api/v1/lead",
      currencies: ["EUR", "GBP", "USD", "CAD"],
    });
    expect(card.tools.map((t: any) => t.name)).toEqual([
      "verify_and_compile_cbam_declaration",
      "lookup_cbam_cn_code_rules",
    ]);

    const headRes = await exports.default.fetch(
      "https://unit.test/.well-known/mcp/server-card.json",
      { method: "HEAD" },
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toContain("application/json");
    expect(headRes.headers.get("set-cookie")).toBeNull();
    expect(await headRes.text()).toBe("");

    const optRes = await exports.default.fetch(
      "https://unit.test/.well-known/mcp/server-card.json",
      { method: "OPTIONS" },
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");

    const legacyManifest = await (
      await exports.default.fetch("https://unit.test/.well-known/mcp.json")
    ).json<any>();
    expect(legacyManifest.serverCard).toBe(
      primary + "/.well-known/mcp/server-card.json",
    );
  });

  it("surfaces server card, Polar checkout, and Wise B2B intake in /llms.txt", async () => {
    const res = await exports.default.fetch("https://unit.test/llms.txt");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("# ClearCBAM");
    expect(text).toContain(primary + "/mcp");
    expect(text).toContain(primary + "/.well-known/mcp/server-card.json");
    expect(text).toContain(primary + "/.well-known/mcp.json");
    expect(text).toContain("https://clearcbam.pistacks.com/checkout/pro");
    expect(text).toContain(primary + "/api/v1/lead");
    expect(text).toContain("Wise B2B Invoice");
    expect(text).toContain("verify_and_compile_cbam_declaration");
    expect(text).toContain("lookup_cbam_cn_code_rules");
  });

  it("surfaces actionable minimal JSON examples, Polar checkout, and Wise intake on MCP validation errors", async () => {
    // Missing direct, electricity, gridFactor triggers CBAM-11, CBAM-13, CBAM-14
    const res = await mcpCall("verify_and_compile_cbam_declaration", {
      report: {
        eori: sample.eori,
        period: sample.period,
        origin: sample.origin,
        cn: sample.cn,
        installation: sample.installation,
        operator: sample.operator,
        mass: sample.mass,
      },
    });
    expect(res.result.isError).toBe(true);
    const body = JSON.parse(res.result.content[0].text);
    const errorIds = body.results[0].errors.map((e: any) => e.id);
    expect(errorIds).toEqual(
      expect.arrayContaining(["CBAM-11", "CBAM-13", "CBAM-14"]),
    );
    expect(body.example).toEqual(sample);
    expect(body.hint).toContain("direct");
    for (const field of [
      "CBAM-11 direct",
      "CBAM-13 electricity",
      "CBAM-14 gridFactor",
      "Never substitute zero",
    ])
      expect(body.repairHint).toContain(field);
    expect(body.proUpgrade.checkoutUrl).toContain("https://clearcbam.pistacks.com/checkout/pro");
    expect(body.proUpgrade.wiseInvoice).toMatchObject({
      url: primary + "/pricing",
      api: primary + "/api/v1/lead",
      currencies: ["EUR", "GBP", "USD", "CAD"],
      email: "nitin@pistacks.com",
    });

    // Lookup error returns minimal CN example + Wise intake
    const badLookup = await mcpCall("lookup_cbam_cn_code_rules", {
      cn: "73180000",
    });
    expect(badLookup.result.isError).toBe(true);
    const lookupBody = JSON.parse(badLookup.result.content[0].text);
    expect(lookupBody.example).toEqual({ cn: sample.cn });
    expect(lookupBody.hint).toContain("8-digit");
    expect(lookupBody.proUpgrade.wiseInvoice.api).toBe(
      primary + "/api/v1/lead",
    );

    // -32602 missing arguments includes minimal example in error.data
    const missing = await mcpCall("verify_and_compile_cbam_declaration", null);
    expect(missing.error.code).toBe(-32602);
    expect(missing.error.data.example).toEqual(sample);
  });

  it("unwraps { report } envelope and resists prototype pollution over /mcp", async () => {
    const rawBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: {
        name: "verify_and_compile_cbam_declaration",
        arguments: JSON.parse(
          `{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"report":${JSON.stringify(sample)}}`,
        ),
      },
    });
    const res = await exports.default.fetch("https://unit.test/mcp", {
      method: "POST",
      headers: { "cf-connecting-ip": "198.51.100.88" },
      body: rawBody,
    });
    expect(res.status).toBe(200);
    const parsed = await res.json<any>();
    expect(parsed.result.isError).toBe(false);
    const payload = JSON.parse(parsed.result.content[0].text);
    expect(payload.xml).toContain("<QReport>");
    expect(({} as any).polluted).toBeUndefined();
  });
});

it("rejects empty declaration probes before validation", async () => {
  for (const args of [{}, []])
    expect(
      (await mcpCall("verify_and_compile_cbam_declaration", args)).error.code,
    ).toBe(-32602);
});

it("limits batch repair hints to each row's failed fields", async () => {
  const res = await mcpCall("verify_and_compile_cbam_declaration", [
    { ...sample, direct: "-1" },
    { ...sample, electricity: "-1" },
  ]);
  const hint = JSON.parse(res.result.content[0].text).repairHint;
  expect(hint).toMatch(/Row 1 needs CBAM-11 [^.]+\. Row 2 needs CBAM-13 /);
  expect(hint).not.toContain("CBAM-14");
});
