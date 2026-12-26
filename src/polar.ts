import { Webhook } from "standardwebhooks";
import { DurableObject } from "cloudflare:workers";
import { createHash } from "node:crypto";

export const organizationId = "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab";
export const benefitId = "cfa18e50-f46a-4092-a4e5-80e40c54fc00";
export type PackBindings = {
  POLAR_PACK29_PRODUCT_ID?: string;
  POLAR_PACK29_URL?: string;
  POLAR_PASS99_PRODUCT_ID?: string;
  POLAR_PASS99_URL?: string;
};
export const PASS99_CREDITS = 12;
export const PASS99_TTL_MS = 365 * 86400 * 1000;
// Receipt IDs are bearer credentials. Never accept short invoice numbers.
export const receiptId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);

export async function findPackDetails(env: Env, id: string) {
  if (!receiptId(id)) return;
  const order =
    (await env.POLAR_LEDGER.getByName("checkout:" + id).target()) ?? id;
  const balance = await env.POLAR_LEDGER.getByName(
    "pack:" + order,
  ).packBalance();
  if (balance.available > 0) return { order, ...balance };
}

export async function findPack(env: Env, id: string) {
  return (await findPackDetails(env, id))?.order;
}

type Grant = { time: number; license?: string; revoked: boolean };
const limit = 256 * 1024;

async function readBody(req: Request) {
  if (Number(req.headers.get("content-length")) > limit) return null;
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const buffer = new Uint8Array(limit);
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return buffer.subarray(0, length);
    if (length + value.length > limit) {
      await reader.cancel();
      return null;
    }
    buffer.set(value, length);
    length += value.length;
  }
}

function micros(value: unknown) {
  const match =
    typeof value === "string" &&
    /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(
      value,
    );
  if (!match) return null;
  const time =
    Date.parse(match[1] + match[3]) * 1000 +
    Number((match[2] ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(time) && time > 0 ? time : null;
}

type Access = { time: number; until: number; active: boolean };
type Change = {
  receipt: string;
  grant?: Grant;
  isSubscription?: boolean;
  ref?: string;
  order?: string;
  created?: number;
  time: number;
  state: "paid" | "refunded" | "created" | "active" | "trialing" | "revoked";
  until: number;
};

// One object per subscription, including its orders, or per standalone order.
// Synchronous storage makes comparison and updates atomic across deliveries.
export class PolarLedger extends DurableObject<Env> {
  // Every workspace and checkout alias spends from the same order object.
  updatePack(
    state: "created" | "paid" | "refunded",
    totalCredits = 1,
    ttlMs?: number,
  ) {
    const kv = this.ctx.storage.kv;
    const prior = kv.get<string>("pack");
    if (
      !prior ||
      state === "refunded" ||
      (prior === "created" && state === "paid")
    ) {
      kv.put("pack", state);
      if (state === "paid") {
        kv.put("credits", totalCredits);
        kv.put("plan", totalCredits > 1 ? "pass99" : "pack29");
        if (ttlMs != null && ttlMs > 0) kv.put("expiresAt", Date.now() + ttlMs);
        else kv.delete("expiresAt");
      } else if (state === "refunded") {
        kv.put("credits", 0);
      }
    }
    return this.packAvailable();
  }
  packBalance() {
    const kv = this.ctx.storage.kv;
    if (kv.get("pack") !== "paid") return { available: 0 };
    const expiresAt = kv.get<number>("expiresAt");
    if (expiresAt != null && expiresAt <= Date.now()) {
      kv.put("pack", "expired");
      kv.put("credits", 0);
      return { available: 0 };
    }
    const credits = kv.get<number>("credits") ?? 1;
    if (credits <= 0) {
      kv.put("pack", "spent");
      return { available: 0 };
    }
    return {
      available: credits,
      expiresAt,
      plan: kv.get<string>("plan") ?? "pack29",
    };
  }
  packAvailable() {
    return this.packBalance().available > 0;
  }
  spendPack() {
    const { available } = this.packBalance();
    if (available <= 0) return false;
    const remaining = available - 1;
    this.ctx.storage.kv.put("credits", remaining);
    if (remaining <= 0) this.ctx.storage.kv.put("pack", "spent");
    return true;
  }
  spendPackIdempotent(
    idempotencyKey: string,
  ): "spent" | "already_spent" | "empty" {
    const kv = this.ctx.storage.kv;
    const marker = "spend:" + idempotencyKey;
    if (kv.get<boolean>(marker)) return "already_spent";
    const { available } = this.packBalance();
    if (available <= 0) return "empty";
    const remaining = available - 1;
    kv.put("credits", remaining);
    if (remaining <= 0) kv.put("pack", "spent");
    kv.put(marker, true);
    return "spent";
  }

  // Dedicated paid:<order> objects share the binding, never the subscription
  // alarm. Persist the first wakeup and dedup marker in one transaction.
  async queuePaid(order: string, totalAmountCents: number) {
    if (!validId(order) || !positiveCents(totalAmountCents)) return;
    await this.ctx.storage.transaction(async (tx) => {
      if (await tx.get("delivery")) return;
      await tx.put("delivery", {
        attempts: 0,
        totalAmountCents,
        key: createHash("sha256").update(order).digest("hex"),
      });
      await tx.setAlarm(Date.now() + 1000);
    });
  }

  async alarm() {
    const storage = this.ctx.storage;
    const delivery = storage.kv.get<
      { attempts: number; key?: string; totalAmountCents?: number } | "sent"
    >("delivery");
    if (!delivery || delivery === "sent") return;
    // Older alarms have no verified gross total. Allow a qualified replay.
    if (
      !delivery.key ||
      !/^[a-f0-9]{64}$/.test(delivery.key) ||
      !positiveCents(delivery.totalAmountCents)
    ) {
      storage.kv.delete("delivery");
      return;
    }
    // Arm before network I/O so even an interrupted attempt has a retry.
    const delay = Math.min(3600, 30 * 2 ** delivery.attempts);
    storage.kv.put("delivery", {
      ...delivery,
      attempts: delivery.attempts + 1,
    });
    await storage.setAlarm(Date.now() + delay * 1000);
    try {
      const response = await fetch("https://ops.pistacks.com/v1/event", {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
        headers: {
          "content-type": "application/json",
          "user-agent": "ClearCBAM/1.0",
          "idempotency-key": delivery.key,
        },
        body: JSON.stringify({
          app: "clearcbam",
          kind: "funnel",
          stage: "checkout_paid",
          order_id: delivery.key,
          totalAmountCents: delivery.totalAmountCents,
          isBot: false,
          route: "/api/webhooks/polar",
          context: "order.paid",
        }),
      });
      // A cleanup failure must not retry an acknowledged payment.
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) return; // Includes redirects. Never follow them.
    } catch {
      return;
    }
    storage.kv.put("delivery", "sent");
    await storage.deleteAlarm();
  }

  // A grant identifies a license, but only product-scoped billing events
  // can fund it. Keep the link immutable and read current access on each use.
  link(target: string) {
    const kv = this.ctx.storage.kv;
    const prior = kv.get<string>("target");
    if (prior && prior !== target) return false;
    kv.put("target", target);
    return true;
  }
  target() {
    return this.ctx.storage.kv.get<string>("target");
  }
  permits(license: string) {
    const kv = this.ctx.storage.kv;
    const grant = kv.get<Grant>("grant");
    if (!grant || grant.revoked || grant.license !== license) return false;
    if (kv.get<Access>("subscription"))
      return (kv.get<Access>("access")?.until ?? 0) > Date.now();
    return (
      kv.get<Change>("funding")?.state === "paid" && !kv.get("isSubscription")
    );
  }
  apply(change: Change) {
    const kv = this.ctx.storage.kv;
    const { time, state, order, until } = change;
    const ref = kv.get<string>("ref");
    if (ref && change.ref && ref !== change.ref) return null;
    const snapshot = () => ({
      ref: kv.get<string>("ref"),
      access: kv.get<Access>("access"),
      revision: kv.get<number>("revision") ?? 0,
    });
    if (kv.get("event:" + change.receipt)) return snapshot();
    kv.put("event:" + change.receipt, true);
    if (!ref && change.ref) kv.put("ref", change.ref);

    let subscription = kv.get<Access>("subscription");
    let funding = kv.get<Change>("funding");
    if (change.isSubscription) kv.put("isSubscription", true);
    let grant = kv.get<Grant>("grant");
    if (change.grant) {
      if (
        grant &&
        (time < grant.time || (time === grant.time && grant.revoked))
      )
        return snapshot();
      grant = change.grant;
      kv.put("grant", grant);
    } else if (order) {
      const key = "order:" + order;
      const prior = kv.get<Change>(key);
      // Refund delivery time says nothing about which renewal it funded.
      // A full refund is terminal for that order, even on a late paid retry.
      if (prior?.state === "refunded" || (prior && state === "created"))
        return snapshot();
      change.created ??= prior?.created ?? time;
      kv.put(key, change);
      if (state === "created") return snapshot();
      if (
        funding &&
        funding.order !== order &&
        (change.created < (funding.created ?? funding.time) ||
          (change.created === funding.created && funding.state === "refunded"))
      )
        return snapshot();
      funding = change;
      kv.put("funding", funding);
    } else {
      if (
        subscription &&
        (time < subscription.time ||
          (time === subscription.time && (until || !subscription.until)))
      )
        return snapshot();
      subscription = { time, until, active: state === "active" };
      kv.put("subscription", subscription);
    }

    // A metadata update cannot undo a refund. Only a later paid order
    // releases the block, and access still requires a subscription period.
    const access = grant?.revoked
      ? { time: grant.time, until: 0, active: false }
      : funding?.state === "refunded"
        ? { time: funding.time, until: 0, active: false }
        : subscription;
    if (access) {
      kv.put("access", access);
      kv.put("revision", (kv.get<number>("revision") ?? 0) + 1);
    }
    // Replays return the latest projection to heal a failed workspace RPC.
    return snapshot();
  }
}

const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);

const positiveCents = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

// Inspect signed markers locally. Never forward webhook metadata to Ops.
function excludedPayment(fields: Record<string, unknown> | undefined) {
  for (const [name, value] of Object.entries(fields ?? {})) {
    const key = name.replace(/[_-]/g, "").toLowerCase();
    if (
      /^(is)?(internal|sandbox|test|testing|preview|synthetic)(mode)?$/.test(
        key,
      ) &&
      value !== false &&
      value !== 0 &&
      value !== "0" &&
      value !== "false"
    )
      return true;
    if (
      /^(is)?(live|livemode|paid)$/.test(key) &&
      value !== true &&
      value !== 1 &&
      value !== "1" &&
      value !== "true"
    )
      return true;
    if (
      ["amount", "amountcents", "totalamount", "totalamountcents"].includes(
        key,
      ) &&
      !positiveCents(value)
    )
      return true;
    if (
      ["environment", "env", "source", "mode"].includes(key) &&
      typeof value === "string" &&
      /(?:^|[^a-z0-9])(sandbox|test|testing|preview|qa|synthetic|internal|smoke|mock|staging|local|dev|development)(?:$|[^a-z0-9])/i.test(
        value,
      )
    )
      return true;
  }
  return false;
}

// New checkouts carry opaque references. Existing subscriptions still carry
// the original workspace hash and must continue to renew and revoke.
async function workspaceFor(env: Env, ref: unknown) {
  if (receiptId(ref))
    return env.POLAR_LEDGER.getByName("reference:" + ref).target();
  if (typeof ref === "string" && /^[a-f0-9]{64}$/.test(ref)) return ref;
}

export async function polarWebhook(
  req: Request,
  env: Env & PackBindings & { POLAR_WEBHOOK_SECRET?: string },
  trackPaid: boolean,
) {
  const fail = (status: number, error: string) =>
    Response.json({ error }, { status });
  if (req.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const bytes = await readBody(req);
  if (!bytes) return fail(413, "Too large");
  const secret = env.POLAR_WEBHOOK_SECRET;
  const timestamp = req.headers.get("webhook-timestamp") ?? "";
  const id = req.headers.get("webhook-id");
  const signature = req.headers.get("webhook-signature");
  if (!secret || !id || !signature || !/^[1-9]\d{9}$/.test(timestamp))
    return fail(401, "Invalid signature");
  // Standard Webhooks checks the original bytes, HMAC in constant time and
  // a 300s clock tolerance. A literal dashboard key may also start with whsec_.
  const headers = {
    "webhook-id": id,
    "webhook-timestamp": timestamp,
    "webhook-signature": signature.trim().replace(/,\s*(?=v\d+,)|\s+/g, " "),
  };
  const verified = (secret.startsWith("whsec_") ? [false, true] : [true]).some(
    (raw) => {
      try {
        const verifier = raw
          ? new Webhook(new TextEncoder().encode(secret), { format: "raw" })
          : new Webhook(secret);
        verifier.verify(bytes, headers, { jsonParse: false });
        return true;
      } catch {
        return false;
      }
    },
  );
  if (!verified) return fail(401, "Invalid signature");

  let event;
  try {
    event = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
    );
  } catch {
    return fail(400, "Invalid event");
  }
  const type = event?.type;
  const data = event?.data;
  if (typeof type !== "string") return fail(400, "Invalid event");
  const received = () => Response.json({ received: true });
  const grant = [
    "benefit_grant.created",
    "benefit_grant.updated",
    "benefit_grant.cycled",
    "benefit_grant.revoked",
  ].includes(type);
  const order = ["order.created", "order.paid", "order.refunded"].includes(
    type,
  );
  if (
    !grant &&
    !order &&
    ![
      "subscription.created",
      "subscription.cycled",
      "subscription.paused",
      "subscription.resumed",
      "subscription.updated",
      "subscription.active",
      "subscription.canceled",
      "subscription.revoked",
      "subscription.uncanceled",
      "subscription.past_due",
    ].includes(type)
  )
    return received();
  if (!data) return received();
  // Fulfillment also handles creation and subscription events. Those cannot
  // establish a paid conversion, even if they already grant access.
  const recordPayment = async () => {
    if (
      !trackPaid ||
      type !== "order.paid" ||
      data.paid !== true ||
      (data.status != null && data.status !== "paid") ||
      !validId(data.id) ||
      !positiveCents(data.total_amount) ||
      [event, event.metadata, data, data.metadata].some(excludedPayment) ||
      data.discount?.basis_points === 10000 ||
      data.discount?.percent_off === 100 ||
      data.discount_percentage === 100 ||
      (positiveCents(data.subtotal_amount) &&
        data.discount_amount >= data.subtotal_amount) ||
      [
        data.organization_id,
        data.product?.organization_id,
        data.customer?.organization_id,
      ].some((org) => org != null && org !== organizationId)
    )
      return;
    await env.POLAR_LEDGER.getByName("paid:" + data.id).queuePaid(
      data.id,
      data.total_amount,
    );
  };
  const partialRefund =
    data.status === "partially_refunded" ||
    (data.status !== "refunded" &&
      Number.isSafeInteger(data.refunded_amount) &&
      Number.isSafeInteger(data.total_amount) &&
      data.refunded_amount < data.total_amount);
  const packProduct = env.POLAR_PACK29_PRODUCT_ID?.trim();
  const passProduct = env.POLAR_PASS99_PRODUCT_ID?.trim();
  const isPack =
    !!packProduct &&
    data.product_id === packProduct &&
    data.product_id !== env.POLAR_PRODUCT_PRO;
  const isPass =
    !!passProduct &&
    data.product_id === passProduct &&
    data.product_id !== env.POLAR_PRODUCT_PRO &&
    data.product_id !== packProduct;
  if (order && (isPack || isPass)) {
    if (
      data.subscription_id != null ||
      [
        data.organization_id,
        data.product?.organization_id,
        data.customer?.organization_id,
      ].some((org) => org != null && org !== organizationId)
    )
      return received();
    if (!receiptId(data.id) || !micros(event.timestamp))
      return fail(400, "Invalid order");
    if (type === "order.refunded" && partialRefund) return received();
    const isPaidOrder =
      (type === "order.paid" &&
        data.paid !== false &&
        (data.status == null || data.status === "paid")) ||
      (isPass &&
        type === "order.created" &&
        (data.paid === true || data.status === "paid"));
    const state =
      type === "order.refunded" || data.status === "refunded"
        ? "refunded"
        : isPaidOrder
          ? "paid"
          : "created";
    try {
      const active = await env.POLAR_LEDGER.getByName(
        "pack:" + data.id,
      ).updatePack(
        state,
        isPass ? PASS99_CREDITS : 1,
        isPass ? PASS99_TTL_MS : undefined,
      );
      if (receiptId(data.checkout_id))
        await env.POLAR_LEDGER.getByName("checkout:" + data.checkout_id).link(
          data.id,
        );
      const ref = await workspaceFor(env, data.metadata?.reference_id);
      if (active && ref) await env.CBAM_DO.getByName(ref).attachPack(data.id);
      await recordPayment();
      return received();
    } catch {
      return fail(503, "Billing storage unavailable");
    }
  }
  if (!env.POLAR_PRODUCT_PRO) return received();
  if (grant) {
    if (
      data.benefit_id !== benefitId ||
      data.benefit?.organization_id !== organizationId ||
      (data.product_id != null && data.product_id !== env.POLAR_PRODUCT_PRO)
    )
      return received();
  } else if (data.product_id !== env.POLAR_PRODUCT_PRO) return received();
  const reference = grant ? undefined : data.metadata?.reference_id;
  if (
    reference != null &&
    !receiptId(reference) &&
    (typeof reference !== "string" || !/^[a-f0-9]{64}$/.test(reference))
  )
    return fail(400, "Missing billing reference");
  const time = micros(event.timestamp);
  const sub = order || grant ? data.subscription_id : data.id;
  if (!time || !validId(data.id) || (sub != null && !validId(sub)))
    return fail(400, "Invalid event");
  let state: Change["state"];
  let benefit: Grant | undefined;
  if (grant) {
    const license = data.properties?.license_key_id;
    const revoked =
      type === "benefit_grant.revoked" ||
      data.is_revoked === true ||
      data.is_granted === false;
    if (
      (!sub && !validId(data.order_id)) ||
      (!revoked &&
        (!validId(license) ||
          data.is_granted !== true ||
          data.is_revoked !== false))
    )
      return fail(400, "Invalid grant");
    benefit = {
      time,
      revoked,
      license: validId(license) ? license : undefined,
    };
    state = revoked ? "revoked" : "created";
  } else if (order) {
    state =
      type === "order.paid"
        ? "paid"
        : type === "order.refunded"
          ? "refunded"
          : "created";
    if (state === "refunded" && partialRefund) return received();
  } else if (
    [
      "subscription.revoked",
      "subscription.paused",
      "subscription.past_due",
    ].includes(type)
  )
    state = "revoked";
  else if (data.status === "active" || data.status === "trialing")
    state = data.status;
  else if (
    [
      "canceled",
      "paused",
      "past_due",
      "unpaid",
      "incomplete",
      "incomplete_expired",
    ].includes(data.status)
  )
    state = "revoked";
  else return fail(400, "Invalid subscription");
  const end =
    state === "active" || state === "trialing"
      ? micros(data.current_period_end)
      : 0;
  if (end === null) return fail(400, "Invalid subscription period");
  const key = sub
    ? "subscription:" + sub
    : "order:" + (grant ? data.order_id : data.id);
  try {
    const receipt = createHash("sha256").update(id).digest("hex");
    if (
      benefit?.license &&
      !benefit.revoked &&
      !(await env.POLAR_LEDGER.getByName("license:" + benefit.license).link(
        key,
      ))
    )
      return fail(400, "Conflicting license link");
    const result = await env.POLAR_LEDGER.getByName(key).apply({
      receipt,
      grant: benefit,
      isSubscription: !!sub,
      ref: await workspaceFor(env, reference),
      time,
      state,
      until: Math.floor(end / 1000),
      order: order ? data.id : undefined,
      created: order ? (micros(data.created_at) ?? undefined) : undefined,
    });
    if (!result) return fail(400, "Conflicting billing reference");
    const { access, ref: workspace } = result;
    if (workspace && sub && access) {
      await env.CBAM_DO.getByName(workspace).polarBilling(
        sub,
        result.revision,
        access.time,
        access.until,
        access.active,
      );
    }
    // Replays also enqueue to heal an interrupted handoff after fulfillment.
    await recordPayment();
    // Receipts are diagnostic only. A KV write throttle must not fail fulfillment.
    await env.POLAR_EVENTS.put(receipt, JSON.stringify({ type, time, state }), {
      expirationTtl: 30 * 86400,
    }).catch(() => console.error("Polar receipt storage unavailable"));
    return workspace
      ? received()
      : Response.json({ received: true, mode: "license_key_activation" });
  } catch {
    return fail(503, "Billing storage unavailable");
  }
}

export async function licensed(env: Env, id: string) {
  const target = await env.POLAR_LEDGER.getByName("license:" + id).target();
  return !!target && env.POLAR_LEDGER.getByName(target).permits(id);
}
