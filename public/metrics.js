// Route only the shared collector through anonymous, preflight-free fetch.
// Keep the shared script on this path even when native sendBeacon is absent.
{
  const send = navigator.sendBeacon?.bind(navigator);
  navigator.sendBeacon = (url, body) => {
    if (url !== "https://ops.pistacks.com/v1/beacon")
      return send?.(url, body) ?? false;

    async function post() {
      const event = JSON.parse(body instanceof Blob ? await body.text() : body);
      if (event.stage === "upgrade_click") return;
      if (event.referrer) {
        try {
          const ref = new URL(event.referrer);
          event.referrer = /^https?:$/.test(ref.protocol) &&
            !/^\/(?:api\/(?:v1\/)?)?checkout(?:\/|$)/i.test(ref.pathname) &&
            !/(^|\.)polar\.sh$/i.test(ref.hostname)
            ? ref.origin + ref.pathname
            : "";
        } catch {
          event.referrer = "";
        }
      }
      const response = await fetch(url, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify(event),
        referrerPolicy: "no-referrer",
        credentials: "omit",
        keepalive: true,
      });
      if (!response.ok) console.warn("Metrics rejected", response.status);
    }
    post().catch(() => console.warn("Metrics delivery failed"));
    return true;
  };
}
