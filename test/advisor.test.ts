import { describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { sample } from "../src/verifier";
import {
  buildFallbackSynthesis,
  createWorkersAiChunkDeduper,
  dedupeWorkersAiChunk,
  validateProposalIntegrity,
} from "../src/advisorAgent";
import type { DeclarationV2 } from "../src/cbamFinance";

describe("Pillar 2: CBAM Advisor security, state authority, and streaming guards", () => {
  it("blocks unauthorized /agents/* namespaces, missing cookies, cross-workspace rooms, and invalid Origin headers", async () => {
    // Unknown / internal DO namespaces must return 404
    const resOther = await exports.default.fetch(
      "https://unit.test/agents/cbam-do/anything",
    );
    expect(resOther.status).toBe(404);
    const resLedger = await exports.default.fetch(
      "https://unit.test/agents/polar-ledger/anything",
    );
    expect(resLedger.status).toBe(404);

    // Establish two separate workspaces
    const w1Res = await exports.default.fetch("https://unit.test/api/workspace");
    const cookie1 = w1Res.headers.get("set-cookie")!.split(";")[0];
    const w1 = await w1Res.json<{ advisorRoomId: string }>();
    expect(w1.advisorRoomId).toMatch(/^[a-f0-9]{32}$/);

    const w2Res = await exports.default.fetch("https://unit.test/api/workspace");
    const cookie2 = w2Res.headers.get("set-cookie")!.split(";")[0];
    const w2 = await w2Res.json<{ advisorRoomId: string }>();
    expect(w2.advisorRoomId).not.toBe(w1.advisorRoomId);

    // No cookie -> 403
    const noCookie = await exports.default.fetch(
      `https://unit.test/agents/cbam-advisor-agent/${w1.advisorRoomId}/get-messages`,
    );
    expect(noCookie.status).toBe(403);

    // Cross-workspace room access -> 403
    const crossWs = await exports.default.fetch(
      `https://unit.test/agents/cbam-advisor-agent/${w1.advisorRoomId}/get-messages`,
      { headers: { cookie: cookie2 } },
    );
    expect(crossWs.status).toBe(403);

    // Mismatched Origin on GET -> 403
    const badOriginGet = await exports.default.fetch(
      `https://unit.test/agents/cbam-advisor-agent/${w1.advisorRoomId}/get-messages`,
      { headers: { cookie: cookie1, origin: "https://evil.example" } },
    );
    expect(badOriginGet.status).toBe(403);

    // Missing Origin on WebSocket upgrade -> 403
    const noOriginWs = await exports.default.fetch(
      `https://unit.test/agents/cbam-advisor-agent/${w1.advisorRoomId}`,
      { headers: { cookie: cookie1, upgrade: "websocket" } },
    );
    expect(noOriginWs.status).toBe(403);

    // Authenticated same-origin GET /get-messages with absent Origin -> 200
    const okGet = await exports.default.fetch(
      `https://unit.test/agents/cbam-advisor-agent/${w1.advisorRoomId}/get-messages`,
      { headers: { cookie: cookie1, "sec-fetch-site": "same-origin" } },
    );
    expect(okGet.status).toBe(200);
  });

  it("enforces compliance integrity guard (F06) and Workers AI streaming deduplication + empty-prose fallback", () => {
    // Reject changing origin to EU/exempt country
    const euChange = validateProposalIntegrity(
      {
        rowIndex: 0,
        rowId: "r1",
        field: "origin",
        value: "DE",
        rationale: "Avoid CBAM",
      },
      sample,
    );
    expect(euChange.ok).toBe(false);

    // Reject changing CN to non-Annex I code
    const nonAnnex = validateProposalIntegrity(
      {
        rowIndex: 0,
        rowId: "r1",
        field: "cn",
        value: "39269097",
        rationale: "Reclassify",
      },
      sample,
    );
    expect(nonAnnex.ok).toBe(false);

    // Allow valid production route modeling
    const okRoute = validateProposalIntegrity(
      {
        rowIndex: 0,
        rowId: "r1",
        field: "productionRoute",
        value: "EAF",
        rationale: "Model EAF route",
      },
      sample,
    );
    expect(okRoute.ok).toBe(true);

    // Stateful Workers AI dual-token deduper turns A,A,B,B into A,B while preserving A,A,A,A -> A,A
    const dedupe = createWorkersAiChunkDeduper();
    const out = ["I", "I", "'ve", "'ve", " checked", " checked", "100", "100", "100", "100"]
      .map(dedupe)
      .join("");
    expect(out).toBe("I've checked100100");
    expect(
      dedupeWorkersAiChunk(
        "This is a duplicated sentence chunk.",
        "This is a duplicated sentence chunk.",
      ),
    ).toBe("");
    expect(
      dedupeWorkersAiChunk(
        "This is a cumulative prefix frame ",
        "This is a cumulative prefix frame with continuation.",
      ),
    ).toBe("with continuation.");

    // Empty-prose fallback synthesizes from tool summaries
    const fallback = buildFallbackSynthesis(["Inspected 1 item: 180 tCO2e"]);
    expect(fallback).toContain("Inspected 1 item: 180 tCO2e");
  });

  it("saves, hydrates, and clears declarations via /api/declaration and /api/workspace", async () => {
    const init = await exports.default.fetch("https://unit.test/api/workspace");
    const cookie = init.headers.get("set-cookie")!.split(";")[0];

    const customDecl: DeclarationV2 = {
      schemaVersion: 2,
      declarationId: "decl-save-1",
      revision: 3,
      rows: [{ ...sample, operator: "Persisted Mill Co" }],
      metadata: [{ rowId: "row-1", productionRoute: "EAF" }],
      financeInputs: { etsPriceEur: "82", priceSource: "user_planning_scenario" },
      updatedAt: new Date().toISOString(),
    };

    const saveRes = await exports.default.fetch(
      "https://unit.test/api/declaration",
      {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(customDecl),
      },
    );
    expect(saveRes.status).toBe(200);

    const hydrated = await (
      await exports.default.fetch("https://unit.test/api/workspace", {
        headers: { cookie },
      })
    ).json<{ savedDeclaration: DeclarationV2 | null }>();
    expect(hydrated.savedDeclaration?.rows[0].operator).toBe("Persisted Mill Co");
    // Server owns revision counter (starts at 1 for new declarationId)
    expect(hydrated.savedDeclaration?.revision).toBe(1);

    const delRes = await exports.default.fetch(
      "https://unit.test/api/declaration",
      { method: "DELETE", headers: { cookie } },
    );
    expect(delRes.status).toBe(200);

    const afterClear = await (
      await exports.default.fetch("https://unit.test/api/workspace", {
        headers: { cookie },
      })
    ).json<{ savedDeclaration: DeclarationV2 | null }>();
    expect(afterClear.savedDeclaration).toBeNull();

    // Two-tab optimistic concurrency conflict check (409 on stale expectedRevision)
    const firstSave = await (
      await exports.default.fetch("https://unit.test/api/declaration", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ ...customDecl, revision: 1 }),
      })
    ).json<{ declaration: DeclarationV2 }>();
    // Importing a replacement declaration over an existing saved declaration succeeds when passing last server-confirmed revision
    const importOverExisting = await exports.default.fetch(
      "https://unit.test/api/declaration",
      {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          ...customDecl,
          rows: [{ ...sample, mass: "345", operator: "Imported Replacement Mill" }],
          expectedRevision: firstSave.declaration.revision,
        }),
      },
    );
    expect(importOverExisting.status).toBe(200);
    const secondSave = await importOverExisting.json<{ declaration: DeclarationV2 }>();
    expect(secondSave.declaration.revision).toBe(firstSave.declaration.revision + 1);
    expect(secondSave.declaration.rows[0].mass).toBe("345");

    const staleConflict = await exports.default.fetch(
      "https://unit.test/api/declaration",
      {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          ...customDecl,
          expectedRevision: firstSave.declaration.revision,
        }),
      },
    );
    expect(staleConflict.status).toBe(409);
  });

  it("enforces atomic idempotency across PolarLedger and CbamWorkspaceDO.reserveBundle", async () => {
    const orderId = crypto.randomUUID();
    const ledger = env.POLAR_LEDGER.getByName("pack:" + orderId);
    await ledger.updatePack("paid", 1);

    const key = "retry-key-001";
    expect(await ledger.spendPackIdempotent(key)).toBe("spent");
    expect(await ledger.spendPackIdempotent(key)).toBe("already_spent");
    expect(await ledger.spendPackIdempotent("new-key-002")).toBe("empty");

    // End-to-end workspace reserveBundle retry lifecycle
    const orderId2 = crypto.randomUUID();
    await env.POLAR_LEDGER.getByName("pack:" + orderId2).updatePack("paid", 2);
    const ws = env.CBAM_DO.getByName("ws-bundle-test-" + crypto.randomUUID());
    await ws.attachPack(orderId2);
    expect(await ws.reserveBundle("idem-bundle-1")).toBe(true);
    // Retrying same idempotency key does not consume second credit
    expect(await ws.reserveBundle("idem-bundle-1")).toBe(true);
    const st = await ws.status();
    expect(st.packs).toBe(1);
    // New idempotency key consumes the remaining credit
    expect(await ws.reserveBundle("idem-bundle-2")).toBe(true);
    expect((await ws.status()).packs).toBe(0);
    expect(await ws.reserveBundle("idem-bundle-3")).toBe(false);
  });
});
