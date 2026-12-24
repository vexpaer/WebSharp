import { siteKey } from "./site";

const extensionUrl = chrome.runtime.getURL("");
const firefox = extensionUrl.startsWith("moz-extension:");
const safari = extensionUrl.startsWith("safari-web-extension:");
const usesIsolatedDocToken = firefox || safari;

export const browserEngine: "firefox" | "safari" | "chromium" = firefox
  ? "firefox"
  : safari
    ? "safari"
    : "chromium";

export async function protectStorage() {
  if (typeof chrome.storage?.local?.setAccessLevel === "function") {
    await chrome.storage.local.setAccessLevel({
      accessLevel: "TRUSTED_CONTEXTS",
    });
  }
}

export function bridgeName() {
  const scope = globalThis as typeof globalThis & { websharpDoc?: string };
  return usesIsolatedDocToken
    ? "websharp.web:" + (scope.websharpDoc ??= crypto.randomUUID())
    : "websharp.web";
}

// Chromium may reject a new popup while the previous one is closing.
// Retry only presentation, never an authorization decision or an operation.
export async function openConsent(
  windowId: number,
  stillPending: () => Promise<boolean>,
) {
  if (typeof chrome.action?.openPopup !== "function") return false;
  const delays = usesIsolatedDocToken ? [0] : [0, 80, 180, 320];
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (!(await stillPending())) return false;
    try {
      await chrome.action.openPopup(
        usesIsolatedDocToken ? undefined : { windowId },
      );
      return true;
    } catch {
      // The badge remains available if the browser requires an explicit click.
    }
  }
  return false;
}

export async function current(tabId: number) {
  // Firefox and Safari lack Chromium's documentLifecycle/documentId. Probe the
  // top frame's isolated world on each request, including after consent.
  if (usesIsolatedDocToken) {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => {
        if (self !== top) return null;
        const scope = globalThis as typeof globalThis & {
          websharpDoc?: string;
        };
        return {
          href: location.href,
          doc: (scope.websharpDoc ??= crypto.randomUUID()),
        };
      },
    });
    if (!probe?.result || probe.frameId !== 0) throw Error("DENIED");
    const origin = siteKey(probe.result.href);
    if (!origin) throw Error("DENIED");
    return { origin, doc: probe.result.doc, tabId };
  }
  const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
  if (
    !frame ||
    frame.documentLifecycle !== "active" ||
    !siteKey(frame.url) ||
    !frame.documentId
  )
    throw Error("DENIED");
  return { origin: siteKey(frame.url), doc: frame.documentId, tabId };
}

export type Frame = { origin: string; tabId: number; doc: string };

export function senderFrame(port: chrome.runtime.Port): Frame | undefined {
  const sender = port.sender,
    tab = sender?.tab,
    doc = usesIsolatedDocToken
      ? /^websharp\.web:([a-f0-9-]{36})$/.exec(port.name)?.[1]
      : sender?.documentId,
    origin = siteKey(sender?.url);
  if (
    (!usesIsolatedDocToken && port.name !== "websharp.web") ||
    sender?.id !== chrome.runtime.id ||
    !tab?.id ||
    tab.incognito ||
    sender.frameId !== 0 ||
    !doc ||
    !origin ||
    (!usesIsolatedDocToken &&
      !origin.startsWith("file:") &&
      sender.origin !== origin)
  ) {
    return;
  }
  return { origin, doc, tabId: tab.id };
}
