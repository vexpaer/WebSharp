import { siteKey } from "./site";

const firefox = chrome.runtime.getURL("").startsWith("moz-extension:");
export async function protectStorage() {
  if (!firefox)
    await chrome.storage.local.setAccessLevel({
      accessLevel: "TRUSTED_CONTEXTS",
    });
}

export function bridgeName() {
  const scope = globalThis as typeof globalThis & { positronDoc?: string };
  return firefox
    ? "positron.web:" + (scope.positronDoc ??= crypto.randomUUID())
    : "positron.web";
}

export function openConsent(windowId: number) {
  return chrome.action.openPopup(firefox ? undefined : { windowId });
}

export async function current(tabId: number) {
  // Firefox lacks Chromium's documentLifecycle. Probe the top frame's
  // isolated world on each request, including after the consent prompt.
  if (firefox) {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => {
        if (self !== top) return null;
        const scope = globalThis as typeof globalThis & {
          positronDoc?: string;
        };
        return {
          href: location.href,
          doc: (scope.positronDoc ??= crypto.randomUUID()),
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
    doc = firefox
      ? /^positron\.web:([a-f0-9-]{36})$/.exec(port.name)?.[1]
      : sender?.documentId,
    origin = siteKey(sender?.url);
  if (
    (!firefox && port.name !== "positron.web") ||
    sender?.id !== chrome.runtime.id ||
    !tab?.id ||
    tab.incognito ||
    sender.frameId !== 0 ||
    !doc ||
    !origin ||
    (!firefox && !origin.startsWith("file:") && sender.origin !== origin)
  ) {
    return;
  }
  return { origin, doc, tabId: tab.id };
}
