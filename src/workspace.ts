import { licensed } from "./polar";
import { DurableObject } from "cloudflare:workers";
import type { Row } from "./verifier";
import type { DeclarationV2 } from "./cbamFinance";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
export class CbamWorkspaceDO extends DurableObject<Env> {
  private sql = this.ctx.storage.sql;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY,v TEXT)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY, expires INTEGER, data TEXT, locked INTEGER DEFAULT 0)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS rate_limits(k TEXT PRIMARY KEY, window_start INTEGER, count INTEGER)",
    );
    if (!this.get("secret"))
      this.set("secret", randomBytes(32).toString("hex"));
  }
  rateLimit(key: string, maxRequests: number, windowMs: number) {
    const now = Date.now();
    const row = this.sql
      .exec<{ window_start: number; count: number }>(
        "SELECT window_start, count FROM rate_limits WHERE k=?",
        key,
      )
      .toArray()[0];
    if (!row || now - row.window_start >= windowMs) {
      this.sql.exec(
        "INSERT OR REPLACE INTO rate_limits(k, window_start, count) VALUES(?,?,1)",
        key,
        now,
      );
      return true;
    }
    if (row.count >= maxRequests) return false;
    this.sql.exec("UPDATE rate_limits SET count=count+1 WHERE k=?", key);
    return true;
  }
  private get(k: string) {
    return this.sql
      .exec<{ v: string }>("SELECT v FROM state WHERE k=?", k)
      .toArray()[0]?.v;
  }
  private set(k: string, v: string) {
    this.sql.exec("INSERT OR REPLACE INTO state VALUES (?,?)", k, v);
  }
  billing(id: string, time: number, until: number, active = false) {
    if (time <= Number(this.get("time" + id) || 0)) return;
    this.set("time" + id, String(time));
    return this.setAccess(id, until, active);
  }
  polarBilling(
    id: string,
    revision: number,
    time: number,
    until: number,
    active: boolean,
  ) {
    // RPCs can finish out of order. The ledger revision orders projections,
    // including those recomputed on a delayed refund or renewal.
    if (revision <= Number(this.get("revision" + id) || 0)) return;
    this.set("revision" + id, String(revision));
    const legacy = Number(this.get("time" + id) || 0);
    // Legacy revocations win throughout their ambiguous millisecond.
    if (
      Math.floor(time / 1000) < legacy ||
      (Math.floor(time / 1000) === legacy && until)
    )
      return;
    return this.setAccess(id, until, active);
  }
  private setAccess(id: string, until: number, active: boolean) {
    this.set("paid" + id, String(until));
    if (active && until > Date.now() && !this.get("converted" + id)) {
      this.set("converted" + id, "1");
      return true;
    }
    return false;
  }
  activateLicense(id: string, until: number) {
    this.set("licenseId", id);
    this.set("licenseUntil", String(until));
  }
  private async hasLicense() {
    const license = this.get("licenseId");
    return (
      !!license &&
      Number(this.get("licenseUntil")) > Date.now() &&
      (await licensed(this.env, license))
    );
  }
  attachPack(order: string) {
    this.set("pack:" + order, "1");
  }
  private async packs(spend = false) {
    let available = 0;
    for (const { k } of this.sql
      .exec<{ k: string }>(
        "SELECT k FROM state WHERE k LIKE 'pack:%' ORDER BY rowid",
      )
      .toArray()) {
      const ledger = this.env.POLAR_LEDGER.getByName(k);
      if (spend) {
        if (await ledger.spendPack()) return 1;
        this.sql.exec("DELETE FROM state WHERE k=?", k);
      } else {
        const balance = await ledger.packBalance();
        if (balance.available > 0) available += balance.available;
        else this.sql.exec("DELETE FROM state WHERE k=?", k);
      }
    }
    return available;
  }
  async status() {
    return {
      ...this.usage(await this.hasLicense()),
      packs: await this.packs(),
    };
  }
  private usage(valid: boolean, licenseOnly = false) {
    const month = new Date().toISOString().slice(0, 7);
    const pro =
      valid ||
      (!licenseOnly &&
        this.sql
          .exec(
            "SELECT 1 FROM state WHERE k LIKE 'paid%' AND k != 'paidlicense' AND CAST(v AS INTEGER)>? LIMIT 1",
            Date.now(),
          )
          .toArray().length > 0);
    return {
      month,
      pro,
      used: Number(this.get(month) || 0),
      ai: Number(this.get("ai" + month) || 0),
    };
  }
  async reserve(ai = false, licenseOnly = false) {
    const {
      month,
      pro,
      used,
      ai: tokens,
    } = this.usage(await this.hasLicense(), licenseOnly);
    if (ai) {
      if (tokens + 8192 > (pro ? 819200 : 16384)) return false;
      this.set("ai" + month, String(tokens + 8192));
    } else {
      if (!pro) return !licenseOnly && !!(await this.packs(true));
      this.set(month, String(used + 1));
    }
    return true;
  }
  async canExport(idempotencyKey?: string) {
    if (idempotencyKey && this.get("export_done:" + idempotencyKey)) return true;
    const { pro, packs } = await this.status();
    return pro || packs > 0;
  }
  async reserveBundle(idempotencyKey: string, licenseOnly = false) {
    // P1-10: Universal completed reservation check before branching on current entitlement
    const doneKey = "export_done:" + idempotencyKey;
    if (this.get(doneKey)) return true;

    const { month, pro, used } = this.usage(
      await this.hasLicense(),
      licenseOnly,
    );
    if (pro) {
      this.set(doneKey, "pro");
      this.set(month, String(used + 1));
      return true;
    }
    if (licenseOnly) return false;

    const intentKey = "export_intent:" + idempotencyKey;
    const existingPack = this.get(intentKey);
    if (existingPack) {
      const outcome = await this.env.POLAR_LEDGER.getByName(
        existingPack,
      ).spendPackIdempotent(idempotencyKey);
      if (outcome === "spent" || outcome === "already_spent") {
        this.set(doneKey, existingPack);
        return true;
      }
      this.sql.exec("DELETE FROM state WHERE k=?", intentKey);
    }

    for (const { k } of this.sql
      .exec<{ k: string }>(
        "SELECT k FROM state WHERE k LIKE 'pack:%' ORDER BY rowid",
      )
      .toArray()) {
      this.set(intentKey, k);
      const outcome = await this.env.POLAR_LEDGER.getByName(
        k,
      ).spendPackIdempotent(idempotencyKey);
      if (outcome === "spent" || outcome === "already_spent") {
        this.set(doneKey, k);
        return true;
      }
      this.sql.exec("DELETE FROM state WHERE k=?", k);
      this.sql.exec("DELETE FROM state WHERE k=?", intentKey);
    }
    return false;
  }
  advisorRoomId(workspace: string) {
    return createHmac("sha256", this.get("secret")!)
      .update("advisor:" + workspace)
      .digest("hex")
      .slice(0, 32);
  }
  saveDeclaration(snapshot: DeclarationV2, expectedRevision?: number) {
    const existing = this.loadDeclaration();
    if (
      existing &&
      existing.declarationId === snapshot.declarationId &&
      expectedRevision !== existing.revision
    ) {
      return { conflict: true as const, current: existing };
    }
    const nextRevision =
      existing && existing.declarationId === snapshot.declarationId
        ? existing.revision + 1
        : 1;
    const saved: DeclarationV2 = {
      ...snapshot,
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
    };
    this.set("declaration_v2", JSON.stringify(saved));
    return { conflict: false as const, current: saved };
  }
  loadDeclaration(): DeclarationV2 | null {
    const raw = this.get("declaration_v2");
    if (!raw) return null;
    try {
      return JSON.parse(raw) as DeclarationV2;
    } catch {
      return null;
    }
  }
  clearDeclaration() {
    this.sql.exec("DELETE FROM state WHERE k='declaration_v2'");
  }
  private sign(id: string) {
    return createHmac("sha256", this.get("secret")!).update(id).digest("hex");
  }
  invite(row: Row) {
    const id = crypto.randomUUID();
    this.sql.exec("DELETE FROM links WHERE expires<? AND locked=0", Date.now());
    this.sql.exec(
      "INSERT INTO links(id,expires,data) VALUES(?,?,?)",
      id,
      Date.now() + 604800000,
      JSON.stringify(row),
    );
    return id + "." + this.sign(id);
  }
  lookup(id: string, sig: string) {
    if (
      !/^[a-f0-9]{64}$/.test(sig) ||
      !timingSafeEqual(Buffer.from(sig), Buffer.from(this.sign(id)))
    )
      return null;
    const record = this.sql
      .exec<{ data: string }>(
        "SELECT data FROM links WHERE id=? AND locked=0 AND expires>?",
        id,
        Date.now(),
      )
      .toArray()[0];
    return record ? (JSON.parse(record.data) as Row) : null;
  }
  lock(id: string, row: Row) {
    return (
      this.sql.exec(
        "UPDATE links SET locked=1,data=? WHERE id=? AND locked=0 AND expires>?",
        JSON.stringify(row),
        id,
        Date.now(),
      ).rowsWritten === 1
    );
  }
  certificates() {
    return this.sql
      .exec<{ data: string }>(
        "SELECT data FROM links WHERE locked=1 ORDER BY rowid DESC LIMIT 100",
      )
      .toArray()
      .map((x) => JSON.parse(x.data) as Row);
  }
}
