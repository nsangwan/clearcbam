import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ["https://example.org/a?q=private#fragment", "https://example.org/a"],
  ["https://cbam.pistacks.com/api/checkout/monthly?private", ""],
  ["https://clearcbam.pistacks.com/checkout/pro", ""],
  ["https://buy.polar.sh/private", ""],
  ["invalid", ""],
])("sanitizes referrer %s and suppresses duplicate upgrades", async (referrer, expected) => {
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", {});
  await import("../public/metrics.js");
  for (const stage of ["upgrade_click", "pageview"]) {
    navigator.sendBeacon("https://ops.pistacks.com/v1/beacon",
      new Blob([JSON.stringify({ stage, referrer })], { type: "application/json" }));
  }
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const [, init] = fetch.mock.calls[0];
  expect(init.referrerPolicy).toBe("no-referrer");
  expect(JSON.parse(init.body)).toEqual({ stage: "pageview", referrer: expected });
});

it.each([true, false])("initializes the declaration after a Wise form (mass present: %s)", async (present) => {
  const label = { nodeType: 3, textContent: "Net mass (t)" };
  const declaration = {
    elements: present ? { mass: { labels: [{ firstChild: label }] } } : {},
    querySelectorAll: () => [],
  };
  const invoice = { elements: {}, querySelectorAll: () => [] };
  const nodes = {
    form: invoice,
    "#declarationForm": declaration,
    "#mill": null,
    ".samples": { dataset: { start: "0" } },
    "#pages": { replaceChildren() {} },
    "#files": { replaceChildren() {} },
    "#link": { replaceChildren() {} },
    "#status": {},
  };
  vi.stubGlobal("document", {
    body: { dataset: { record: "[{}]" } },
    querySelector: (selector) => selector in nodes ? nodes[selector] : {},
    querySelectorAll: () => [],
    addEventListener() {},
  });
  vi.stubGlobal("window", { addEventListener() {} });
  vi.stubGlobal("location", { hash: "", pathname: "/", search: "" });
  vi.stubGlobal("Node", { TEXT_NODE: 3 });
  vi.stubGlobal("FormData", class {
    constructor(form) {
      expect(form).toBe(declaration);
      return [["cn", "27160000"]];
    }
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ certificates: [] }),
  }));
  vi.useFakeTimers();
  try {
    await import("../public/app.js");
    expect(nodes["#status"].textContent).toBe("Checking…");
    expect(label.textContent).toBe(present ? "Quantity (MWh)" : "Net mass (t)");
    expect(declaration.oninput).toBeTypeOf("function");
    expect(invoice.oninput).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("leaves checkout tracking to the redirect and propagates stored QA mode", async () => {
  const fetch = vi.fn();
  const addEventListener = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", { webdriver: false });
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("localStorage", { getItem: (key) => key === "pistack_internal" ? "1" : null });
  vi.stubGlobal("document", {
    body: { dataset: { record: "[]" } },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener,
  });
  await import("../public/app.js");
  const click = addEventListener.mock.calls.find(([name]) => name === "click")[1];
  const link = { pathname: "/checkout/pro", search: "" };
  click({ target: { closest: () => link } });
  expect(link.search).toBe("?internal=1");
  expect(fetch).not.toHaveBeenCalled();
});

it("expands and submits price feedback without upgrade_click", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  const feedback = { nextElementSibling: {}, querySelector: () => ({}), reset() {} };
  const addEventListener = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", { webdriver: false, sendBeacon: vi.fn() });
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("FormData", class {
    constructor() { return [["email", "buyer@example.org"]]; }
  });
  vi.stubGlobal("document", {
    body: { dataset: { record: "[]" } },
    querySelector: () => null,
    querySelectorAll: (selector) => selector === ".price-feedback form" ? [feedback] : [],
    addEventListener,
  });
  await import("../public/app.js");
  const click = addEventListener.mock.calls.find(([name]) => name === "click")[1];
  click({ target: { tagName: "SUMMARY", closest: () => null } });
  expect(fetch).not.toHaveBeenCalled();
  await feedback.onsubmit({ preventDefault() {} });
  expect(feedback.hidden).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/api/price-feedback", expect.objectContaining({
    method: "POST", body: JSON.stringify({ email: "buyer@example.org" }),
  }));
  expect(navigator.sendBeacon).not.toHaveBeenCalled();
});
