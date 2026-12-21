import { siteKey } from "./site";
const scope = globalThis as typeof globalThis & {
  positronInjected?: boolean;
  positronDoc?: string;
};
if (self === top && siteKey(location.href) && !scope.positronInjected) {
  scope.positronInjected = true;
  const name = chrome.runtime.getURL("").startsWith("moz-extension:")
    ? "positron.web:" + (scope.positronDoc ??= crypto.randomUUID())
    : "positron.web";
  let port: chrome.runtime.Port | undefined;
  const local = location.protocol === "file:";
  const reply = (data: unknown) =>
    window.postMessage(data, local ? "/" : location.origin);
  function open() {
    const channel = chrome.runtime.connect({ name });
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
      (local
        ? !["null", "file://"].includes(e.origin)
        : e.origin !== location.origin) ||
      !["positron.request", "positron.cancel"].includes(e.data?.bridge)
    )
      return;
    const { id, op, params, sessionId, v, operationKey } = e.data;
    if (typeof id !== "string" || id.length > 128) return;
    if (e.data.bridge === "positron.cancel") {
      port?.postMessage({ id, cancel: true });
      return;
    }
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
