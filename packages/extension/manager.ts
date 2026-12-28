// Private to this worker instance. Correlates data and control ports in the
// manager, never carries a browser identity, credential or grant.
const instance = crypto.randomUUID();
export function portInfo() {
  return { instance, extensionVersion: chrome.runtime.getManifest().version };
}

let listener: chrome.runtime.Port | undefined;
let opening = false;
let pending: ReturnType<typeof setTimeout> | undefined;
const backoff = [250, 1000, 4000];

// Only a Windows native host on the current, acknowledged control port may
// request reload. A fresh startup or successful runtime RPC can restart a
// depleted retry budget. Never replay a command or reconnect after reload.
export function watchManager() {
  return open(0);
}

async function open(attempt: number) {
  if (opening || listener || pending !== undefined) return;
  opening = true;
  let port: chrome.runtime.Port | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let ready = false,
    done = false;
  function lost() {
    if (done || listener !== port) return;
    done = true;
    clearTimeout(deadline);
    listener = undefined;
    const index = ready ? 0 : attempt;
    if (index < backoff.length) {
      pending = setTimeout(() => {
        pending = undefined;
        void open(index + 1);
      }, backoff[index]);
    }
  }
  try {
    if ((await chrome.runtime.getPlatformInfo()).os !== "win") return;
    const current = chrome.runtime.connectNative("dev.websharp.runtime");
    port = listener = current;
    current.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      lost();
    });
    current.onMessage.addListener((message) => {
      if (done || listener !== current) return;
      if (message?.op === "manager.ready") {
        ready = true;
        clearTimeout(deadline);
      } else if (ready && message?.op === "manager.reload") {
        done = true;
        listener = undefined;
        chrome.runtime.reload();
      }
    });
    deadline = setTimeout(() => {
      if (!ready && !done) {
        lost();
        current.disconnect();
      }
    }, 5000);
    current.postMessage({
      op: "manager.watch",
      version: chrome.runtime.getManifest().version,
      instance,
    });
  } catch {
    lost();
    port?.disconnect();
  } finally {
    opening = false;
  }
}
