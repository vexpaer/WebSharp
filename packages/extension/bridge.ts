const scope = globalThis as typeof globalThis & { positronInjected?: boolean };
if (self === top && location.protocol === "https:" && !scope.positronInjected) {
  scope.positronInjected = true;
  let port: chrome.runtime.Port | undefined;
  const reply = (data: unknown) => window.postMessage(data, location.origin);
  function open() {
    const channel = chrome.runtime.connect({ name: "positron.web" });
    channel.onMessage.addListener(reply);
    channel.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === channel) port = undefined;
    });
    return channel;
  }
  window.addEventListener("message", (e) => {
    if (
      e.source !== self ||
      e.origin !== location.origin ||
      e.data?.bridge !== "positron.request"
    )
      return;
    const { id, op, params, sessionId, v, operationKey } = e.data;
    if (typeof id !== "string" || id.length > 128) return;
    try {
      const q = { v, id, op, params, sessionId, operationKey };
      if (new TextEncoder().encode(JSON.stringify(q)).length > 254000)
        throw Error();
      (port ??= open()).postMessage(q);
    } catch {
      reply({
        bridge: "positron.response",
        id,
        ok: false,
        error: { code: "INVALID_ARGUMENT" },
      });
    }
  });
  addEventListener("pagehide", () => {
    port?.disconnect();
    port = undefined;
  });
}
export {};
