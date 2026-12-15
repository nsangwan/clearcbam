// Route only the shared collector through anonymous, preflight-free fetch.
// Keep the shared script on this path even when native sendBeacon is absent.
{
  const send = navigator.sendBeacon?.bind(navigator);
  navigator.sendBeacon = (url, body) => {
    if (url !== "https://ops.pistacks.com/v1/beacon")
      return send?.(url, body) ?? false;

    async function post() {
      // beacon.js sends JSON Blobs with raw checkout URLs. app.js supplies
      // the corresponding upgrade event as a string with a safe CTA name.
      if (body instanceof Blob && body.type === "application/json") {
        body = await body.text();
        if (JSON.parse(body).stage === "upgrade_click") return;
      }
      const response = await fetch(url, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "text/plain" },
        body,
        credentials: "omit",
        keepalive: true,
      });
      if (!response.ok) console.warn("Metrics rejected", response.status);
    }
    post().catch(() => console.warn("Metrics delivery failed"));
    return true;
  };
}
