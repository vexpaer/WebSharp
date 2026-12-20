import { siteKey } from "./site";
type Args = Record<string, unknown>;
const uuid = () => crypto.randomUUID();
const firefox = chrome.runtime.getURL("").startsWith("moz-extension:");
const credentials = (async () => {
  if (!firefox)
    await chrome.storage.local.setAccessLevel({
      accessLevel: "TRUSTED_CONTEXTS",
    });
  let { profile, token } = await chrome.storage.local.get(["profile", "token"]);
  if (!profile || !token) {
    profile = uuid();
    token = uuid();
    await chrome.storage.local.set({ profile, token });
  }
  return { profile, token };
})();
function native() {
  const port = chrome.runtime.connectNative("dev.positron.runtime");
  const pending = new Map<
    string,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >();
  let dead = false;
  port.onMessage.addListener((m) => {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.ok) p?.resolve(m.result);
    else p?.reject(Error(m.error?.code ?? "INTERNAL"));
  });
  function close() {
    dead = true;
    for (const p of pending.values()) p.reject(Error("NOT_CONNECTED"));
    pending.clear();
  }
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    close();
  });
  function send(
    op: string,
    params: unknown = {},
    meta: Args = {},
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      if (dead) return reject(Error("HOST_MISSING"));
      const id = String(meta.id ?? uuid());
      if (pending.has(id)) return reject(Error("CONFLICT"));
      if (pending.size >= 64) return reject(Error("BUSY"));
      pending.set(id, { resolve, reject });
      port.postMessage({ v: 1, type: "request", id, op, params, ...meta });
    });
  }
  const ready = credentials
    .then((c) => send("hello", { major: 1, minor: 0 }, c))
    .then((r) => {
      if (r.major !== 1) throw Error("VERSION_MISMATCH");
    });
  return {
    async call(op: string, params?: unknown, meta?: Args) {
      await ready;
      return send(op, params, meta);
    },
    end() {
      close();
      port.disconnect();
    },
    get dead() {
      return dead;
    },
  };
}
const methods = new Set(
  "session.open session.info session.close process.spawn process.shell terminal.open terminal.resize job.get job.list job.stop job.forget job.output.open job.input.open job.closeStdin fs.select fs.read.open fs.write.open fs.list fs.stat fs.mkdir fs.move fs.remove fs.watch.subscribe fs.watch.next subscription.close service.launch service.list service.get service.channel.open service.stop environment.inspect environment.resolve system.snapshot".split(
    " ",
  ),
);
const peers = new Map<string, () => void>();
async function current(tabId: number) {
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
chrome.runtime.onConnect.addListener((port) => {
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
    sender?.frameId !== 0 ||
    !doc ||
    !origin ||
    (!firefox && !origin.startsWith("file:") && sender.origin !== origin)
  ) {
    port.disconnect();
    return;
  }
  const tabId = tab.id;
  let host: ReturnType<typeof native> | undefined,
    sessionId = "",
    closed = false;
  function disconnect() {
    host?.end();
    host = undefined;
    sessionId = "";
  }
  peers.set(doc, disconnect);
  port.onDisconnect.addListener(() => {
    closed = true;
    disconnect();
    peers.delete(doc);
    admin("grant.expire", {}, { doc, origin }).catch(() => {});
  });
  port.onMessage.addListener(async (m) => {
    const reply = (obj: Args) => {
      if (!closed)
        port.postMessage({ bridge: "positron.response", id: m.id, ...obj });
    };
    try {
      if (!methods.has(m.op) || m.v !== 1 || typeof m.id !== "string")
        throw Error("DENIED");
      const frame = await current(tabId);
      if (closed || frame.doc !== doc || frame.origin !== origin)
        throw Error("SESSION_EXPIRED");
      if (m.op === "session.open") {
        if (host?.dead) disconnect();
        if (sessionId && host) {
          try {
            await host.call("session.info", {}, { sessionId });
          } catch {
            disconnect();
          }
        }
        if (!sessionId) {
          host ??= native();
          sessionId = await host.call(
            "session.open",
            {},
            { origin, doc, tabId },
          );
        }
        reply({ ok: true, result: sessionId });
        return;
      }
      if (!host || !sessionId || sessionId !== m.sessionId)
        throw Error("SESSION_EXPIRED");
      const result = await host.call(m.op, m.params, {
        id: m.id,
        sessionId,
        operationKey: m.operationKey,
      });
      if (m.op === "session.close") disconnect();
      reply({ ok: true, result });
    } catch (e) {
      reply({ ok: false, error: { code: (e as Error).message } });
    }
  });
});
async function admin(op: string, params?: unknown, meta?: Args) {
  const h = native();
  try {
    return await h.call(op, params, meta);
  } finally {
    h.end();
  }
}
type Intent = { origin: string; tabId: number; doc: string; expires: number };
async function ui(m: any) {
  if (m.op === "disconnect") {
    for (const close of peers.values()) close();
    return;
  }
  if (m.op === "begin" || m.op === "attach") {
    const tab = await chrome.tabs.get(m.tabId);
    if (tab.incognito || !siteKey(tab.url)) throw Error("DENIED");
    const ctx = await current(m.tabId);
    if (ctx.origin !== m.origin) throw Error("SESSION_EXPIRED");
    await chrome.scripting.executeScript({
      target: firefox
        ? { tabId: m.tabId, frameIds: [0] }
        : { tabId: m.tabId, documentIds: [ctx.doc] },
      files: ["bridge.js"],
    });
    if (firefox && (await current(m.tabId)).doc !== ctx.doc)
      throw Error("SESSION_EXPIRED");
    if (m.op === "attach") return true;
    const key = uuid();
    await chrome.storage.session.set({
      [key]: { ...ctx, expires: Date.now() + 120000 },
    });
    return chrome.tabs.create({ url: "trust.html#" + key });
  }
  if (m.op === "intent" || m.op === "approve") {
    const ctx: Intent = (await chrome.storage.session.get(m.key))[m.key];
    if (!ctx || ctx.expires < Date.now()) throw Error("SESSION_EXPIRED");
    const frame = await current(ctx.tabId);
    if (frame.doc !== ctx.doc || frame.origin !== ctx.origin)
      throw Error("SESSION_EXPIRED");
    if (m.op === "intent") return ctx;
    await chrome.storage.session.remove(m.key);
    if (m.remember) {
      if (ctx.origin.startsWith("file:")) throw Error("DENIED");
      const match = "https://" + new URL(ctx.origin).hostname + "/*";
      if (!(await chrome.permissions.contains({ origins: [match] })))
        throw Error("DENIED");
      const id =
        "site-" +
        Array.from(new TextEncoder().encode(match), (x) => x.toString(16)).join(
          "",
        );
      if (
        !(await chrome.scripting.getRegisteredContentScripts({ ids: [id] }))
          .length
      )
        await chrome.scripting.registerContentScripts([
          {
            id,
            matches: [match],
            js: ["bridge.js"],
            runAt: "document_start",
            allFrames: false,
          },
        ]);
    }
    peers.get(ctx.doc)?.();
    const grant = await admin(
      "grant.approve",
      { mode: m.mode, remember: m.remember },
      frame,
    );
    const fresh = await current(ctx.tabId).catch(() => null);
    if (fresh?.doc !== ctx.doc || Date.now() > ctx.expires) {
      await admin("grant.revoke", {}, frame);
      throw Error("SESSION_EXPIRED");
    }
    return grant;
  }
  if (m.op === "revoke") {
    await admin("grant.revoke", { stop: m.stop }, { origin: m.origin });
    if (m.origin.startsWith("file:")) return;
    const host = new URL(m.origin).hostname;
    const status = await admin("admin.status");
    if (
      !status.grants.some(
        (g: { remember: boolean; origin: string }) =>
          g.remember && new URL(g.origin).hostname === host,
      )
    ) {
      const match = "https://" + host + "/*";
      const ids = (await chrome.scripting.getRegisteredContentScripts())
        .filter((x) => x.matches?.includes(match))
        .map((x) => x.id);
      if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
      await chrome.permissions.remove({ origins: [match] });
    }
    return;
  }
  if (["admin.status", "admin.logs", "admin.stop"].includes(m.op))
    return admin(m.op, m.params);
  throw Error("DENIED");
}
chrome.runtime.onMessage.addListener((m, s, respond) => {
  if (
    s.id !== chrome.runtime.id ||
    !s.url ||
    !["popup", "trust", "dashboard"].some(
      (name) => s.url!.split("#")[0] === chrome.runtime.getURL(name + ".html"),
    )
  )
    return;
  ui(m).then(
    (result) => respond({ ok: true, result }),
    (e) => respond({ ok: false, error: e.message }),
  );
  return true;
});
export {};
