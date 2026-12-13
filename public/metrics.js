// The shared beacon sends JSON with credentials by default. The collector
// supports anonymous CORS only. Keep all other beacon traffic untouched.
if (navigator.sendBeacon) {
  const send = navigator.sendBeacon.bind(navigator);
  navigator.sendBeacon = (url, body) => {
    if (url !== "https://ops.preps.in/v1/beacon") return send(url, body);
    fetch(url, {
      method: "POST",
      body,
      credentials: "omit",
      keepalive: true,
    }).catch(() => {});
    return true;
  };
}
