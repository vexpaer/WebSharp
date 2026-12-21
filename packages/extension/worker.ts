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
  void ready.catch(() => {});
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

type Frame = { origin: string; tabId: number; doc: string };
type Prompt = {
  key: string;
  frame: Frame;
  op: string;
  params: unknown;
  windowId?: number;
  expiry: number;
  finish: (decision: string) => void;
};
const prompts = new Map<string, Prompt>();
const peers = new Map<
  string,
  { origin: string; reset: (refresh: boolean) => void }
>();
let health = "error",
  jobsActive = false,
  inFlight = 0,
  lastUse = 0;
let lastPaint = "",
  timer: ReturnType<typeof setTimeout> | undefined;
function paint() {
  const state =
    health === "error"
      ? "error"
      : inFlight || jobsActive || Date.now() - lastUse < 2800
        ? "active"
        : "healthy";
  if (state === lastPaint) return;
  lastPaint = state;
  const label =
    state === "error"
      ? "本机服务未连接"
      : state === "active"
        ? "正在使用额外权限"
        : "运行正常";
  void chrome.action.setIcon({
    path: { 16: state + "16.png", 32: state + "32.png", 48: state + "48.png" },
  });
  void chrome.action.setTitle({ title: "Positron · " + label });
}
function touch() {
  health = "healthy";
  lastUse = Date.now();
  paint();
  clearTimeout(timer);
  timer = setTimeout(() => void checkHealth(), 3000);
}
async function admin(op: string, params?: unknown, meta?: Args) {
  const h = native();
  try {
    const result = await h.call(op, params, meta);
    health = "healthy";
    if (op === "admin.ping") jobsActive = !!result.active;
    return result;
  } catch (e) {
    if (
      ["NOT_CONNECTED", "HOST_MISSING", "VERSION_MISMATCH"].includes(
        (e as Error).message,
      )
    )
      health = "error";
    throw e;
  } finally {
    h.end();
    paint();
  }
}
async function checkHealth() {
  try {
    await admin("admin.ping");
    if (jobsActive) {
      clearTimeout(timer);
      timer = setTimeout(() => void checkHealth(), 5000);
    }
  } catch {
    health = "error";
    paint();
  }
}
function startup() {
  void chrome.alarms.create("health", { periodInMinutes: 1 });
  void checkHealth();
}
chrome.runtime.onStartup.addListener(startup);
chrome.runtime.onInstalled.addListener(async () => {
  // Retire per-site injections from 0.1. They are now static, top-frame only.
  const ids = (await chrome.scripting.getRegisteredContentScripts())
    .map((x) => x.id)
    .filter((id) => id.startsWith("site-"));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  startup();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "health") void checkHealth();
});
chrome.windows.onRemoved.addListener((id) => {
  for (const p of prompts.values()) if (p.windowId === id) p.finish("cancel");
});
function cancelFor(doc: string) {
  for (const p of prompts.values()) if (p.frame.doc === doc) p.finish("cancel");
}
async function fresh(frame: Frame) {
  const f = await current(frame.tabId);
  if (f.doc !== frame.doc || f.origin !== frame.origin)
    throw Error("SESSION_EXPIRED");
}
async function promptUser(
  frame: Frame,
  op: string,
  params: unknown,
  signal: AbortSignal,
) {
  if (signal.aborted) throw Error("CANCELLED");
  const tab = await chrome.tabs.get(frame.tabId);
  if (!tab.active || tab.incognito || signal.aborted)
    throw Error("INACTIVE_TAB");
  if (prompts.size) throw Error("BUSY");
  const key = uuid();
  let settle!: (s: string) => void;
  const result = new Promise<string>((resolve) => {
    settle = resolve;
  });
  const cancel = () => p.finish("cancel");
  const timeout = setTimeout(cancel, 105000);
  const p: Prompt = {
    key,
    frame,
    op,
    params,
    expiry: Date.now() + 105000,
    finish(choice) {
      if (!prompts.delete(key)) return;
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      if (p.windowId != null)
        void chrome.windows.remove(p.windowId).catch(() => {});
      settle(choice);
    },
  };
  prompts.set(key, p);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL("trust.html") + "#" + key,
      type: "popup",
      width: 470,
      height: op === "session.open" ? 440 : 570,
      focused: true,
    });
    p.windowId = win?.id;
    if (!prompts.has(key) && win?.id != null)
      void chrome.windows.remove(win.id).catch(() => {});
  } catch {
    cancel();
  }
  const decision = await result;
  if (decision === "cancel" || signal.aborted) throw Error("CANCELLED");
  await fresh(frame);
  return decision;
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
    sender.frameId !== 0 ||
    !doc ||
    !origin ||
    (!firefox && !origin.startsWith("file:") && sender.origin !== origin)
  ) {
    port.disconnect();
    return;
  }
  const frame = { origin, doc, tabId: tab.id };
  let host: ReturnType<typeof native> | undefined,
    sessionId = "",
    closed = false,
    opening: Promise<string> | undefined;
  const requests = new Map<string, AbortController>();
  function reset(refresh: boolean) {
    for (const ctl of requests.values()) ctl.abort();
    cancelFor(frame.doc);
    host?.end();
    host = undefined;
    sessionId = "";
    opening = undefined;
    if (!closed) port.postMessage({ bridge: "positron.state", refresh });
  }
  peers.set(doc, { origin, reset });
  port.onDisconnect.addListener(() => {
    closed = true;
    reset(false);
    peers.delete(doc);
  });
  async function open(
    ask: (op: string) => Promise<string>,
    valid: () => Promise<void>,
  ) {
    if (host?.dead) {
      host = undefined;
      sessionId = "";
    }
    if (sessionId && host) {
      try {
        await host.call("session.info", {}, { sessionId });
        return sessionId;
      } catch {
        host.end();
        host = undefined;
        sessionId = "";
      }
    }
    const h = (host ??= native());
    try {
      return await h.call("session.open", {}, frame);
    } catch (e) {
      if ((e as Error).message !== "AUTH_REQUIRED") throw e;
      const decision = await ask("session.open");
      await valid();
      await admin(
        "grant.approve",
        { mode: decision === "deny" ? "blocked" : "basic", remember: true },
        frame,
      );
      if (decision === "deny") throw Error("DENIED");
      await valid();
      return h.call("session.open", {}, frame);
    }
  }
  port.onMessage.addListener(async (m) => {
    if (typeof m?.id !== "string" || m.id.length > 128) return;
    if (m.cancel === true) {
      requests.get(m.id)?.abort();
      return;
    }
    const reply = (obj: Args) => {
      if (!closed)
        port.postMessage({ bridge: "positron.response", id: m.id, ...obj });
    };
    if (requests.has(m.id) || requests.size >= 32) {
      reply({ ok: false, error: { code: "BUSY" } });
      return;
    }
    const ctl = new AbortController();
    requests.set(m.id, ctl);
    const valid = async () => {
      await fresh(frame);
      if (closed || ctl.signal.aborted) throw Error("SESSION_EXPIRED");
    };
    const ask = (op: string) => {
      port.postMessage({ bridge: "positron.pending", id: m.id });
      return promptUser(frame, op, m.params, ctl.signal);
    };
    try {
      if (!methods.has(m.op) || m.v !== 1) throw Error("DENIED");
      await valid();
      if (m.op === "session.open") {
        opening ??= open(ask, valid)
          .catch((e) => {
            if (!sessionId) {
              host?.end();
              host = undefined;
            }
            throw e;
          })
          .finally(() => {
            opening = undefined;
          });
        const id = await opening;
        await valid();
        sessionId = id;
        health = "healthy";
        paint();
        reply({ ok: true, result: id });
        return;
      }
      if (!host || !sessionId || sessionId !== m.sessionId)
        throw Error("SESSION_EXPIRED");
      const h = host,
        meta = { id: m.id, sessionId, operationKey: m.operationKey };
      const extra = !m.op.startsWith("session.");
      let result;
      const invoke = async (decision?: string) => {
        if (extra) {
          inFlight++;
          if (decision === "once" || decision === "always") touch();
        }
        try {
          const value = await h.call(m.op, m.params, { ...meta, decision });
          if (extra) touch();
          return value;
        } finally {
          if (extra) inFlight--;
        }
      };
      try {
        result = await invoke();
      } catch (e) {
        if ((e as Error).message !== "PERMISSION_REQUIRED") throw e;
        const decision = await ask(m.op);
        await valid();
        if (h !== host || meta.sessionId !== sessionId)
          throw Error("SESSION_EXPIRED");
        result = await invoke(decision);
      }
      if (m.op === "session.close") {
        host.end();
        host = undefined;
        sessionId = "";
      }
      reply({ ok: true, result });
    } catch (e) {
      const code = (e as Error).message;
      if (["NOT_CONNECTED", "HOST_MISSING"].includes(code)) {
        health = "error";
        paint();
      }
      reply({ ok: false, error: { code } });
    } finally {
      requests.delete(m.id);
    }
  });
});
async function ui(m: any, sender: chrome.runtime.MessageSender) {
  const url = sender.url!;
  if (url.split("#")[0] === chrome.runtime.getURL("trust.html")) {
    const p = prompts.get(m.key);
    if (
      !p ||
      url !== chrome.runtime.getURL("trust.html") + "#" + p.key ||
      Date.now() > p.expiry ||
      (p.windowId != null && sender.tab?.windowId !== p.windowId)
    )
      throw Error("SESSION_EXPIRED");
    if (m.op === "intent")
      return { origin: p.frame.origin, op: p.op, params: p.params };
    if (
      m.op !== "answer" ||
      !(
        p.op === "session.open"
          ? ["always", "deny"]
          : ["once", "always", "deny"]
      ).includes(m.decision)
    )
      throw Error("DENIED");
    p.finish(m.decision);
    return true;
  }
  if (m.op === "disconnect") {
    for (const peer of peers.values()) peer.reset(false);
    return;
  }
  if (m.op === "revoke" || m.op === "mode" || m.op === "reset") {
    if (!m.origin || siteKey(m.origin) !== m.origin) throw Error("DENIED");
    const frame = { origin: m.origin, doc: uuid() };
    if (m.op === "reset") return admin("grant.reset", { key: m.key }, frame);
    if (m.op === "mode") {
      if (!["full", "basic", "blocked"].includes(m.mode)) throw Error("DENIED");
      await admin("grant.approve", { mode: m.mode, remember: true }, frame);
    } else await admin("grant.revoke", { stop: !!m.stop }, frame);
    for (const peer of peers.values())
      if (peer.origin === m.origin)
        peer.reset(m.op === "mode" && m.mode !== "blocked");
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
      (n) => s.url!.split("#")[0] === chrome.runtime.getURL(n + ".html"),
    )
  )
    return;
  ui(m, s).then(
    (result) => respond({ ok: true, result }),
    (e) => respond({ ok: false, error: e.message }),
  );
  return true;
});
export {};
