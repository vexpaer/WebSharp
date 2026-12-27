// Only the Windows Native Messaging host can request a reload. Nothing from
// content scripts, the page protocol, or extension UI messages reaches here.
let listener: chrome.runtime.Port | undefined;
let opening = false;
export async function watchManager() {
  if (listener || opening) return;
  opening = true;
  try {
    if ((await chrome.runtime.getPlatformInfo()).os !== "win") return;
    const port = chrome.runtime.connectNative("dev.websharp.runtime");
    listener = port;
    let ready = false;
    port.onMessage.addListener((message) => {
      if (listener !== port) return;
      if (message?.op === "manager.ready") ready = true;
      else if (ready && message?.op === "manager.reload") {
        ready = false;
        chrome.runtime.reload();
      }
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (listener !== port) return;
      listener = undefined;
      // A confirmed listener may have been closed for a binary upgrade.
      // Retry once. A missing or disabled host never starts a retry loop.
      if (ready) setTimeout(() => void watchManager(), 1500);
    });
    port.postMessage({
      op: "manager.watch",
      version: chrome.runtime.getManifest().version,
    });
  } catch {
    listener?.disconnect();
    listener = undefined;
  } finally {
    opening = false;
  }
}
