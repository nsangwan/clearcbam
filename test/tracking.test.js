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
    { upgradeCta: "post_run_pro", upgradeTier: "pro" },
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
  "sends one /api/v1/intent click and suppresses beacon.js upgrade_click for webdriver=%s search=%s selector=%s",
  async (webdriver, search, selector, dataset, source, isInternal) => {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    const addEventListener = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("navigator", {
      webdriver,
      sendBeacon: webdriver ? undefined : vi.fn(),
    });
    vi.stubGlobal("location", {
      origin: "https://clearcbam.pistacks.com",
      pathname: "/",
      search,
    });
    vi.stubGlobal("document", {
      body: { dataset: { record: "[]" } },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener,
    });
    await import("../public/metrics.js");
    await import("../public/app.js");
    const beaconEndpoint = "https://ops.pistacks.com/v1/beacon";
    const shared = (stage) =>
      navigator.sendBeacon(
        beaconEndpoint,
        new Blob([JSON.stringify({ stage, context: "raw-url" })], {
          type: "application/json",
        }),
      );
    // beacon.js upgrade_click must be suppressed by metrics.js (zero double-count).
    shared("upgrade_click");
    const click = addEventListener.mock.calls.find(
      ([name]) => name === "click",
    )[1];
    click({
      target: {
        closest: (selectors) =>
          selectors.split(/,\s*/).includes(selector)
            ? { dataset, tagName: "A" }
            : null,
      },
    });
    shared("pageview");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

    const intentCall = fetch.mock.calls.find(([url]) => url === "/api/v1/intent");
    expect(intentCall).toBeDefined();
    const [, intentInit] = intentCall;
    expect(intentInit).toMatchObject({
      method: "POST",
      keepalive: true,
      headers: isInternal
        ? { "Content-Type": "application/json", "X-PiStack-Internal": "1" }
        : { "Content-Type": "application/json" },
    });
    expect(JSON.parse(intentInit.body)).toMatchObject({
      action: "upgrade_click",
      route: "/",
      source,
    });

    const beaconCalls = fetch.mock.calls.filter(
      ([url]) => url === beaconEndpoint,
    );
    expect(beaconCalls).toHaveLength(1);
    expect(JSON.parse(beaconCalls[0][1].body)).toEqual({
      stage: "pageview",
      context: "raw-url",
    });
  },
);
