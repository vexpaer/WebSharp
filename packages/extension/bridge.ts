import { bridgeName } from "./browser";
import { operations } from "./protocol";
import { siteKey } from "./site";
const scope = globalThis as typeof globalThis & {
  positronInjected?: boolean;
};
if (self === top && siteKey(location.href) && !scope.positronInjected) {
  scope.positronInjected = true;
  const name = bridgeName();
  let port: chrome.runtime.Port | undefined;
  const local = location.protocol === "file:";
  const reply = (data: unknown) =>
    window.postMessage(data, local ? "/" : location.origin);
  function open() {
    const channel = chrome.runtime.connect({ name });
    channel.onMessage.addListener((m) => {
      if (m.bridge === "positron.response" && m.id === selecting)
        selecting = undefined;
      reply(m);
    });
    channel.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === channel) {
        port = undefined;
        selecting = undefined;
      }
    });
    return channel;
  }
  let selecting: string | undefined;
  let announcedSignal: "" | "meta" | "sdk" = "";
  function reportSignal(signal: "meta" | "sdk" | "clear") {
    if (signal === "clear") {
      announcedSignal = "";
    } else {
      if (announcedSignal === "sdk") return;
      if (announcedSignal === "meta" && signal === "meta") return;
      announcedSignal = signal;
    }
    try {
      void chrome.runtime
        .sendMessage({ op: "tab.signal", signal })
        .catch(() => {});
    } catch {
      /* ignore */
    }
  }
  function checkStaticMeta() {
    if (announcedSignal) return;
    if (
      document.querySelector('meta[name="websharp"], meta[name="positron"]')
    ) {
      reportSignal("meta");
    }
  }
  checkStaticMeta();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", checkStaticMeta, {
      once: true,
    });
  }
  window.addEventListener("message", (e) => {
    if (
      e.source !== self ||
      (local
        ? !["null", "file://"].includes(e.origin)
        : e.origin !== location.origin)
    )
      return;
    if (e.data?.bridge === "positron.presence") {
      reportSignal("sdk");
      return;
    }
    if (!["positron.request", "positron.cancel"].includes(e.data?.bridge))
      return;
    const { id, op, params, sessionId, v, operationKey } = e.data;
    if (typeof id !== "string" || id.length > 128) return;
    if (e.data.bridge === "positron.cancel") {
      port?.postMessage({ id, cancel: true });
      if (id === selecting) selecting = undefined;
      return;
    }
    if (
      operations.get(op)?.["x-gesture"] &&
      (!navigator.userActivation.isActive ||
        document.hidden ||
        !document.hasFocus() ||
        selecting)
    ) {
      reply({
        bridge: "positron.response",
        id,
        ok: false,
        error: { code: selecting ? "BUSY" : "USER_GESTURE_REQUIRED" },
      });
      return;
    }
    try {
      const q = { v, id, op, params, sessionId, operationKey };
      if (new TextEncoder().encode(JSON.stringify(q)).length > 254000)
        throw Error();
      (port ??= open()).postMessage(q);
      if (op === "fs.select") selecting = id;
    } catch {
      reply({
        bridge: "positron.response",
        id,
        ok: false,
        error: { code: "INVALID_ARGUMENT" },
      });
    }
  });
  addEventListener("pageshow", (e) => {
    if (e.persisted) {
      announcedSignal = "";
      checkStaticMeta();
    }
  });
  addEventListener("pagehide", () => {
    port?.disconnect();
    port = undefined;
    selecting = undefined;
    reportSignal("clear");
  });
}
export {};
