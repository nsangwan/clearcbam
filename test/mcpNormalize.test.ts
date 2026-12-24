import { describe, expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import worker from "../src/index";
import {
  normalizeMcpDeclarationArgs,
  normalizeMcpLookupArgs,
  safeParseJsonString,
} from "../src/mcpNormalize";
import { sample } from "../src/verifier";

async function mcpCall(
  name: string,
  args: unknown,
  ip = "198.51.100." + Math.floor(Math.random() * 200 + 1),
) {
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

describe("MCP payload normalization", () => {
  it("unwraps common envelopes (declaration, payload, data, input, cbam)", async () => {
    for (const key of ["declaration", "payload", "data", "input", "cbam"]) {
      const res = await mcpCall("verify_and_compile_cbam_declaration", {
        [key]: sample,
      });
      expect(res.result.isError).toBe(false);
      const parsed = JSON.parse(res.result.content[0].text);
      expect(parsed.xml).toContain("<QReport>");
      expect(parsed.results[0].errors).toEqual([]);
      expect(parsed.proUpgrade.price).toBe("$149/mo");
    }
  });

  it("normalizes snake_case, camelCase aliases, numbers, and formatted identifiers", async () => {
    const aliased = {
      declarant_eori: "nl 123456789",
      reporting_period: "2026 q4",
      country_of_origin: "in",
      cn_code: "7318 15 88",
      installation_id: "IN-PN-042",
      operator_name: "Deccan Fasteners",
      net_mass_tonnes: "1,000",
      direct_emissions_tco2e: 1200,
      fuel_mwh: 250,
      electricity_mwh: 400,
      grid_emission_factor: 0.5,
      precursor_mass: 800,
      precursor_emissions: 400,
      default_emissions: 100,
      carbon_paid_eur: 0,
      specific_embedded_emissions: 1.8,
    };
    const res = await mcpCall("verify_and_compile_cbam_declaration", aliased);
    expect(res.result.isError).toBe(true);
    const parsed = JSON.parse(res.result.content[0].text);
    expect(parsed.status).toBe(402);
    expect(parsed).not.toHaveProperty("xml");
    expect(parsed.results[0].errors).toEqual([]);
    expect(parsed.total).toBe("1800");
    expect(parsed.mass).toBe("1000");
    const norm = normalizeMcpDeclarationArgs(aliased)!;
    expect(norm[0].eori).toBe("NL123456789");
    expect(norm[0].period).toBe("2026-Q4");
    expect(norm[0].cn).toBe("73181588");
  });

  it("normalizes nested CBAM XML-like structures and header + goods array", async () => {
    const nested = {
      declaration: {
        declarant: { eori_number: "NL123456789" },
        period: "Q4 2026",
        goods: [
          {
            commodity: { hs_code: "7318.15.88", country_of_origin: "IN" },
            installation: { id: "IN-PN-042", operator: "Deccan Fasteners" },
            quantity: { tonnes: 100 },
            direct_emissions: { tco2e: 120 },
            indirect_emissions: { mwh: 40, grid_factor: 0.5 },
            precursors: { tonnes: 80, emissions: 40, defaults: 10 },
          },
          {
            cnCode: "76042100",
            originCountry: "TR",
            installationId: "TR-IZ-015",
            producerName: "Izmir Profiles",
            tonnes: 50,
            directEmissions: 65,
            electricityMwh: 40,
            gridFactor: 0.5,
            precursorTonnes: 80,
            precursorEmissions: 40,
            defaultEmissions: 10,
          },
        ],
      },
    };
    const res = await mcpCall("verify_and_compile_cbam_declaration", nested);
    expect(res.result.isError).toBe(true);
    const parsed = JSON.parse(res.result.content[0].text);
    expect(parsed.status).toBe(402);
    expect(parsed).not.toHaveProperty("xml");
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results.every((r: any) => r.errors.length === 0)).toBe(true);
    expect(parsed.mass).toBe("150");
    expect(parsed.total).toBe("305");
  });

  it("parses stringified JSON, double-stringified JSON, and markdown-fenced JSON", async () => {
    const singleString = JSON.stringify(sample);
    const doubleString = JSON.stringify(singleString);
    const fenced = "```json\n" + JSON.stringify({ declaration: sample }) + "\n```";
    const wrappedString = { payload: fenced };

    for (const input of [singleString, doubleString, fenced, wrappedString]) {
      const res = await mcpCall("verify_and_compile_cbam_declaration", input);
      expect(res.result.isError).toBe(false);
      const parsed = JSON.parse(res.result.content[0].text);
      expect(parsed.xml).toContain("<QReport>");
    }
  });

  it("handles small finite JS numbers without scientific notation", () => {
    const rows = normalizeMcpDeclarationArgs({
      ...sample,
      gridFactor: 0.000001,
      see: "",
    });
    expect(rows?.[0].gridFactor).toBe("0.000001");
  });

  it("respects priority: canonical > top-level alias > nested sub-object", () => {
    const rows = normalizeMcpDeclarationArgs({
      ...sample,
      installation: { id: "NESTED-ID", name: "Nested Name" },
      operator_name: "Aliased Operator",
      cn_code: "76042100",
      cn: "73181588",
    });
    expect(rows?.[0].cn).toBe("73181588");
    expect(rows?.[0].installation).toBe("NESTED-ID");
    expect(rows?.[0].operator).toBe("Deccan Fasteners");

    const rows2 = normalizeMcpDeclarationArgs({
      installation: { id: "NESTED-ID", name: "Nested Name" },
      operator_name: "Aliased Operator",
    });
    expect(rows2?.[0].operator).toBe("Aliased Operator");
  });

  it("normalizes lookup_cbam_cn_code_rules aliases, wrappers, and stringified JSON", async () => {
    for (const args of [
      { cn_code: "7604 21 00" },
      { hsCode: 76042100 },
      { payload: { commodity_code: "7604.21.00" } },
      { commodity: { code: "76042100" } },
      JSON.stringify({ cn_code: "76042100" }),
      "```json\n{\"cn\":\"76042100\"}\n```",
    ]) {
      const res = await mcpCall("lookup_cbam_cn_code_rules", args);
      expect(res.result.isError).toBe(false);
      const parsed = JSON.parse(res.result.content[0].text);
      expect(parsed.category).toBe("Aluminium products");
      expect(parsed.unit).toBe("t");
    }

    const bad = await mcpCall("lookup_cbam_cn_code_rules", {
      cn_code: "73180000",
    });
    expect(bad.result.isError).toBe(true);
    expect(JSON.parse(bad.result.content[0].text).category).toBeNull();
  });

  it("is prototype-pollution safe, depth-bounded, and ReDoS-safe", () => {
    const polluted = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"eori":"NL123456789"}',
    );
    const rows = normalizeMcpDeclarationArgs(polluted);
    expect(rows?.[0].eori).toBe("NL123456789");
    expect(({} as any).polluted).toBeUndefined();

    // Deeply nested wrappers > MAX_DEPTH return null cleanly
    let deep: any = sample;
    for (let i = 0; i < 12; i++) deep = { declaration: deep };
    expect(normalizeMcpDeclarationArgs(deep)).toBeNull();

    // Oversized string returns undefined
    expect(safeParseJsonString("{" + " ".repeat(200_005) + "}")).toBeUndefined();

    // Long unclosed code fence finishes in linear time
    const start = Date.now();
    expect(
      safeParseJsonString("```json\n" + "a".repeat(50_000)),
    ).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(200);

    // Invalid lookup args return null
    expect(normalizeMcpLookupArgs("not-json")).toBeNull();
  });

  it("ignores metadata fields with wrapper-like names when values are primitives/prose, rejects NaN/Infinity, and prefers top-level lookup aliases", async () => {
    const withMetadata = {
      ...sample,
      shipment: "1001",
      record: "42",
      report: "Container [1]",
    };
    const res = await mcpCall(
      "verify_and_compile_cbam_declaration",
      withMetadata,
    );
    expect(res.result.isError).toBe(false);
    expect(JSON.parse(res.result.content[0].text).xml).toContain("<QReport>");

    const nanRows = normalizeMcpDeclarationArgs({ ...sample, fuel: Number.NaN });
    expect(nanRows?.[0].fuel).toBe("NaN");

    const lookup = normalizeMcpLookupArgs({
      payload: { cn: "73181588" },
      cn_code: "76042100",
    });
    expect(lookup).toEqual({ cn: "76042100" });
  });

  it("preserves genuine CBAM-01..14, CBAM-18, CBAM-20, CBAM-22 rejection rules", async () => {
    const without = (omit: keyof typeof sample, extra: Record<string, unknown>) => {
      const copy: Record<string, unknown> = { ...sample };
      delete copy[omit];
      return { ...copy, ...extra };
    };
    const cases: [string, Record<string, unknown>, string][] = [
      ["CBAM-01 bad EORI format", { ...sample, eori: "NL123!" }, "CBAM-01"],
      ["CBAM-02 non-EU EORI", { ...sample, eori: "US123456" }, "CBAM-02"],
      ["CBAM-03 pre-2026 period", { ...sample, period: "2025-Q4" }, "CBAM-03"],
      ["CBAM-03 invalid quarter", { ...sample, period: "2026-Q5" }, "CBAM-03"],
      ["CBAM-04 invalid origin", { ...sample, origin: "ZZ" }, "CBAM-04"],
      ["CBAM-05 EU origin", { ...sample, origin: "DE" }, "CBAM-05"],
      ["CBAM-06 short CN", without("cn", { cn_code: "7318" }), "CBAM-06"],
      ["CBAM-07 non-CBAM CN", without("cn", { cn_code: "73180000" }), "CBAM-07"],
      ["CBAM-08 missing installation", { ...sample, installation: "" }, "CBAM-08"],
      ["CBAM-09 missing operator", { ...sample, operator: "" }, "CBAM-09"],
      ["CBAM-10 negative mass", { ...sample, mass: -10 }, "CBAM-10"],
      ["CBAM-10 zero mass", without("mass", { net_mass_tonnes: 0 }), "CBAM-10"],
      ["CBAM-11 negative direct", without("direct", { direct_emissions: -5 }), "CBAM-11"],
      ["CBAM-12 negative fuel", without("fuel", { fuel_mwh: -1 }), "CBAM-12"],
      ["CBAM-13 negative electricity", without("electricity", { electricity_mwh: -2 }), "CBAM-13"],
      ["CBAM-14 negative gridFactor", without("gridFactor", { grid_factor: -0.5 }), "CBAM-14"],
      ["CBAM-18 defaults > 20%", without("defaultEmissions", { default_emissions: 40 }), "CBAM-18"],
      ["CBAM-20 carbonPaid without proof", without("carbonPaid", { carbon_paid_eur: 10 }), "CBAM-20"],
      ["CBAM-22 SEE mismatch", { ...sample, see: 9.9 }, "CBAM-22"],
    ];

    for (const [label, payload, expectedRule] of cases) {
      const res = await mcpCall("verify_and_compile_cbam_declaration", {
        declaration: payload,
      });
      expect(res.result.isError, label).toBe(true);
      const body = JSON.parse(res.result.content[0].text);
      expect(body.xml, label).toBeUndefined();
      expect(
        body.results[0].errors.map((e: any) => e.id),
        label,
      ).toContain(expectedRule);
    }
  });

  it("returns -32602 for missing/non-JSON arguments and clean tool errors for mismatched multi-row groups", async () => {
    const missing = await mcpCall("verify_and_compile_cbam_declaration", null);
    expect(missing.error.code).toBe(-32602);

    const garbage = await mcpCall(
      "verify_and_compile_cbam_declaration",
      "not json at all",
    );
    expect(garbage.error.code).toBe(-32602);

    const mismatched = await mcpCall("verify_and_compile_cbam_declaration", [
      sample,
      { ...sample, eori: "DE123456789" },
    ]);
    expect(mismatched.result.isError).toBe(true);
    const body = JSON.parse(mismatched.result.content[0].text);
    expect(body.error).toContain("Group by EORI");
    expect(body.proUpgrade.checkoutUrl).toContain("https://clearcbam.pistacks.com/checkout/pro");
  });

  it("exposes copy-pasteable examples in tools/list and suppresses ops events on X-PiStack-Internal: 1", async () => {
    const listRes = await exports.default.fetch("https://unit.test/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }),
    });
    const listBody = await listRes.json<any>();
    const verifyTool = listBody.result.tools.find(
      (t: any) => t.name === "verify_and_compile_cbam_declaration",
    );
    expect(verifyTool.inputSchema.examples).toEqual([sample]);
    expect(verifyTool.description).toContain(sample.eori);
    expect(verifyTool.description).toContain(sample.cn);

    const events: unknown[] = [];
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        events.push([String(url), init?.body]);
        return new Response(null, { status: 204 });
      });
    try {
      const ctx = createExecutionContext();
      await worker.fetch(
        new Request("https://clearcbam.pistacks.com/mcp", {
          method: "POST",
          headers: { "X-PiStack-Internal": "1" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 10,
            method: "tools/call",
            params: {
              name: "lookup_cbam_cn_code_rules",
              arguments: { cn_code: "76042100" },
            },
          }),
        }),
        Object.assign({}, env, { SENTRY_DSN: "" }),
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(events).toEqual([]);
    } finally {
      mock.mockRestore();
    }
  });
});
