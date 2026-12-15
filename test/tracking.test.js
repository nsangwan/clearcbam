import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  [false, "", 'a[href*="/pricing"]', {}, "navigation", false],
  [
    true,
    "",
    "[data-upgrade-cta]",
    { upgradeCta: "post_run_pro" },
    "post_run_pro",
    true,
  ],
  [
    false,
    "?internal=1",
    "[data-ops-upgrade]",
    { opsUpgrade: "batch" },
    "batch",
    true,
  ],
  [false, "?internal=0", ".upgrade", {}, "navigation", false],
  [false, "", 'a[href*="buy.polar.sh"]', {}, "navigation", false],
])(
  "sends one safe click for webdriver=%s search=%s selector=%s",
  async (webdriver, search, selector, dataset, context, isInternal) => {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    const addEventListener = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("navigator", {
      webdriver,
      sendBeacon: webdriver ? undefined : vi.fn(),
    });
    vi.stubGlobal("location", {
      origin: "https://cbam.pistacks.com",
      pathname: "/",
      search,
    });
    vi.stubGlobal("document", {
      body: { dataset: { record: "[]" } },
      querySelector: () => null,
      addEventListener,
    });
    await import("../public/metrics.js");
    await import("../public/app.js");
    const endpoint = "https://ops.pistacks.com/v1/beacon";
    const shared = (stage) =>
      navigator.sendBeacon(
        endpoint,
        new Blob([JSON.stringify({ stage, context: "raw-url" })], {
          type: "application/json",
        }),
      );
    shared("upgrade_click");
    const click = addEventListener.mock.calls.find(
      ([name]) => name === "click",
    )[1];
    click({
      target: {
        closest: (selectors) =>
          selectors.split(/,\s*/).includes(selector) ? { dataset } : null,
      },
    });
    shared("pageview");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({
        method: "POST",
        mode: "cors",
        credentials: "omit",
        keepalive: true,
        headers: { "Content-Type": "text/plain" },
        body: expect.stringContaining("upgrade_click"),
      }),
    );
    expect(
      fetch.mock.calls.map(([, options]) => JSON.parse(options.body)),
    ).toEqual([
      {
        app: "clearcbam",
        kind: "funnel",
        stage: "upgrade_click",
        route: "/",
        context,
        isInternal,
      },
      { stage: "pageview", context: "raw-url" },
    ]);
  },
);
