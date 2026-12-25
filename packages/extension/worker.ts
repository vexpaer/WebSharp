import {
  createAuditRecorder,
  normalizeAuditSource,
  type AuditSource,
} from "./audit";
import {
  current,
  openConsent,
  protectStorage,
  senderFrame,
  type Frame,
} from "./browser";
import type { PermissionGroup } from "./categories";
import { operations, protocolVersion } from "./protocol";
import { grantKey, siteKey } from "./site";
type Args = Record<string, unknown>;
type TabSignal = "none" | "meta" | "sdk" | "probed" | "connected";
const SIGNAL_RANK: Record<TabSignal, number> = {
  none: 0,
  meta: 1,
  sdk: 2,
  probed: 3,
  connected: 4,
};
type TabPresence = {
  origin: string;
  signal: Exclude<TabSignal, "none">;
  updatedAt: number;
};
const tabPresence = new Map<number, TabPresence>();
function hasPromptForTab(tabId: number): boolean {
  for (const p of prompts.values()) {
    if (p.frame.tabId === tabId) return true;
  }
  return false;
}
function paintTabBadge(tabId: number) {
  if (hasPromptForTab(tabId)) return;
  const info = tabPresence.get(tabId);
  if (!info) {
    void chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    return;
  }
  const color = info.signal === "connected" ? "#1e9e66" : "#6255de";
  void chrome.action.setBadgeText({ tabId, text: "•" }).catch(() => {});
  void chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
}
function recordTabSignal(
  tabId: number,
  origin: string,
  signal: Exclude<TabSignal, "none">,
) {
  const prev = tabPresence.get(tabId);
  if (
    prev &&
    prev.origin === origin &&
    SIGNAL_RANK[prev.signal] > SIGNAL_RANK[signal]
  ) {
    return;
  }
  tabPresence.set(tabId, { origin, signal, updatedAt: Date.now() });
  paintTabBadge(tabId);
  statusChanged();
}
function clearTabSignal(tabId: number) {
  if (tabPresence.delete(tabId)) {
    paintTabBadge(tabId);
    statusChanged();
  }
}
type Challenge = {
  review?: { full: boolean };
  localAccess: "none" | "sandbox" | "global";
  sensitive?: boolean;
  storageScope?: boolean;
  background?: boolean;
  canRemember: boolean;
  category: string;
  revision: string;
  identity?: Record<string, unknown>;
};
const uuid = () => crypto.randomUUID();
const credentials = (async () => {
  await protectStorage();
  let { profile, token } = await chrome.storage.local.get(["profile", "token"]);
  if (!profile || !token) {
    profile = uuid();
    token = uuid();
    await chrome.storage.local.set({ profile, token });
  }
  return { profile, token };
})();
function native() {
  const port = chrome.runtime.connectNative("dev.websharp.runtime");
  const pending = new Map<
    string,
    {
      resolve: (v: { result: any; grantSource?: string }) => void;
      reject: (e: Error) => void;
    }
  >();
  let dead = false;
  port.onMessage.addListener((m) => {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.ok)
      p?.resolve({
        result: m.result,
        grantSource:
          typeof m.grantSource === "string" ? m.grantSource : undefined,
      });
    else
      p?.reject(
        Object.assign(Error(m.error?.code ?? "INTERNAL"), {
          detail:
            typeof m.error?.message === "string" &&
            m.error.message !== m.error?.code
              ? m.error.message
              : undefined,
          challenge: [
            "PERMISSION_REQUIRED",
            "IDENTITY_REVIEW_REQUIRED",
          ].includes(m.error?.code)
            ? m.error
            : undefined,
        }),
      );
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
  ): Promise<{ result: any; grantSource?: string }> {
    return new Promise((resolve, reject) => {
      if (dead) return reject(Error("HOST_MISSING"));
      const id = String(meta.id ?? uuid());
      if (pending.has(id)) return reject(Error("CONFLICT"));
      if (pending.size >= 64) return reject(Error("BUSY"));
      pending.set(id, { resolve, reject });
      port.postMessage({
        v: protocolVersion,
        type: "request",
        id,
        op,
        params,
        ...meta,
      });
    });
  }
  const ready = credentials
    .then((c) => send("hello", {}, c))
    .then(({ result: r }) => {
      if (r.protocol !== protocolVersion) throw Error("VERSION_MISMATCH");
    });
  void ready.catch(() => {});
  return {
    async call(op: string, params?: unknown, meta?: Args) {
      await ready;
      return (await send(op, params, meta)).result;
    },
    async callWithMeta(op: string, params?: unknown, meta?: Args) {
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
type Prompt = {
  key: string;
  frame: Frame;
  op: string;
  params: unknown;
  challenge: Challenge | null;
  panel?: chrome.runtime.Port;
  expiry: number;
  finish: (decision: string) => void;
};
const prompts = new Map<string, Prompt>();
const peers = new Map<
  string,
  { origin: string; grantOrigin?: string; reset: (refresh: boolean) => void }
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
  void chrome.action.setTitle({ title: "WebSharp · " + label });
}
function statusChanged() {
  // Usually no settings page is open. Send only an invalidation, never site data.
  void chrome.runtime.sendMessage({ op: "statusChanged" }).catch(() => {});
}
function touch() {
  health = "healthy";
  lastUse = Date.now();
  paint();
  clearTimeout(timer);
  timer = setTimeout(() => void checkHealth(), 3000);
}
let management: ReturnType<typeof native> | undefined;
let release: ReturnType<typeof setTimeout> | undefined;
let managing = 0;
async function admin(op: string, params?: unknown, meta?: Args) {
  clearTimeout(release);
  if (!management || management.dead) management = native();
  const h = management;
  managing++;
  try {
    const result = await h.call(op, params, meta);
    health = "healthy";
    if (op === "admin.ping") jobsActive = !!result.active;
    if (op.startsWith("grant.") || op === "admin.stop") statusChanged();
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
    if (--managing === 0) {
      release = setTimeout(() => {
        management?.end();
        management = undefined;
      }, 3000);
    }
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
chrome.tabs.onActivated.addListener(({ tabId }) => {
  for (const p of prompts.values())
    if (p.frame.tabId !== tabId) p.finish("cancel");
});
chrome.tabs.onRemoved.addListener((tabId) => {
  tabPresence.delete(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    const nextOrigin = siteKey(changeInfo.url);
    const prev = tabPresence.get(tabId);
    if (!nextOrigin || (prev && prev.origin !== nextOrigin)) {
      clearTabSignal(tabId);
    }
  }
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
  challenge: Challenge | null,
) {
  if (signal.aborted) throw Error("CANCELLED");
  const tab = await chrome.tabs.get(frame.tabId);
  if (
    !tab.active ||
    tab.incognito ||
    !(await chrome.windows.get(tab.windowId)).focused ||
    signal.aborted
  )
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
    challenge,
    expiry: Date.now() + 105000,
    finish(choice) {
      if (!prompts.delete(key)) return;
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      p.panel?.disconnect();
      const tabId = frame.tabId;
      void chrome.action
        .setPopup({ tabId, popup: "popup.html" })
        .catch(() => {});
      paintTabBadge(tabId);
      settle(choice);
    },
  };
  prompts.set(key, p);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const tabId = frame.tabId;
    await chrome.action.setPopup({ tabId, popup: "trust.html#" + key });
    if (prompts.has(key)) {
      const opened = await openConsent(tab.windowId, async () => {
        if (!prompts.has(key) || p.panel || signal.aborted) return false;
        await fresh(frame);
        const currentTab = await chrome.tabs.get(tabId);
        if (
          !currentTab.active ||
          currentTab.windowId !== tab.windowId ||
          !(await chrome.windows.get(tab.windowId)).focused
        )
          throw Error("INACTIVE_TAB");
        return prompts.has(key) && !p.panel && !signal.aborted;
      });
      if (!opened && prompts.has(key) && !p.panel)
        await chrome.action.setBadgeText({ tabId, text: "?" });
    }
  } catch {
    cancel();
  }
  const decision = await result;
  if (decision === "cancel" || signal.aborted) throw Error("CANCELLED");
  await fresh(frame);
  if (!(await chrome.tabs.get(frame.tabId)).active) throw Error("INACTIVE_TAB");
  return decision;
}
// Only a browser-owned toolbar view may receive and decide an intent.
function connectPanel(port: chrome.runtime.Port) {
  const sender = port.sender;
  const key = sender?.url?.split("#")[1] ?? "";
  const p = prompts.get(key);
  if (
    !p ||
    p.panel ||
    sender?.id !== chrome.runtime.id ||
    sender.tab ||
    sender.url !== chrome.runtime.getURL("trust.html") + "#" + key
  ) {
    port.disconnect();
    return;
  }
  p.panel = port;
  port.onDisconnect.addListener(() => p.finish("cancel"));
  port.onMessage.addListener((choice) => {
    const choices = !p.challenge
      ? ["close"]
      : p.challenge.review
        ? ["keep", "fresh", "reject"]
        : ["once", "always", "deny"];
    if (Date.now() <= p.expiry && choices.includes(choice)) p.finish(choice);
  });
  if (!p.challenge) {
    port.postMessage({ origin: p.frame.origin, invalidSignature: true });
    return;
  }
  port.postMessage({
    origin: p.frame.origin,
    op: p.op,
    params: p.params,
    review: p.challenge.review,
    canRemember: p.challenge.canRemember,
    category: p.challenge.category,
    background: p.challenge.background,
    localAccess: p.challenge.localAccess,
    sensitive: p.challenge.sensitive,
    storageScope: p.challenge.storageScope,
    identity: p.challenge.identity,
  });
}
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "websharp.decision") return connectPanel(port);
  const frame = senderFrame(port);
  if (!frame) return port.disconnect();
  const { origin, doc } = frame;
  let host: ReturnType<typeof native> | undefined,
    sessionId = "",
    closed = false,
    opening: Promise<string> | undefined;
  const requests = new Map<string, AbortController>();
  function reset(refresh: boolean) {
    for (const ctl of requests.values()) ctl.abort();
    cancelFor(doc);
    host?.end();
    if (sessionId) statusChanged();
    host = undefined;
    sessionId = "";
    opening = undefined;
    if (!closed) port.postMessage({ bridge: "websharp.state", refresh });
  }
  let warnedInvalidSignature = false;
  const peer = { origin, grantOrigin: undefined as string | undefined, reset };
  peers.set(doc, peer);
  port.onDisconnect.addListener(() => {
    closed = true;
    reset(false);
    peers.delete(doc);
  });
  function rememberIdentity(info: any) {
    // Only the runtime resolves a disk path to a verified grant.
    if (
      typeof info?.grantOrigin === "string" &&
      peer.grantOrigin !== info.grantOrigin
    ) {
      peer.grantOrigin = info.grantOrigin;
      if (sessionId) statusChanged();
    }
  }
  async function open() {
    if (host?.dead) {
      host = undefined;
      sessionId = "";
    }
    if (sessionId && host) {
      try {
        rememberIdentity(await host.call("session.info", {}, { sessionId }));
        return sessionId;
      } catch {
        host.end();
        host = undefined;
        sessionId = "";
      }
    }
    host ??= native();
    const id = await host.call("session.open", {}, frame);
    statusChanged();
    return id;
  }
  port.onMessage.addListener(async (m) => {
    if (typeof m?.id !== "string" || m.id.length > 128) return;
    if (m.cancel === true) {
      requests.get(m.id)?.abort();
      return;
    }
    const reply = (obj: Args) => {
      if (!closed)
        port.postMessage({ bridge: "websharp.response", id: m.id, ...obj });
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
    try {
      const spec = operations.get(m.op);
      if (m.v !== protocolVersion) throw Error("VERSION_MISMATCH");
      if (!spec) throw Error("DENIED");
      await valid();
      if (m.op === "session.probe") {
        recordTabSignal(frame.tabId, frame.origin, "probed");
        try {
          const result = await admin(
            "session.probe",
            {},
            { origin: frame.origin },
          );
          if (!sessionId) rememberIdentity(result);
          reply({
            ok: true,
            result: {
              extensionInstalled: true,
              hostConnected: true,
              ...result,
            },
          });
        } catch (e) {
          const code = (e as Error).message;
          reply({
            ok: true,
            result: {
              available: false,
              extensionInstalled: true,
              hostConnected: false,
              reason: code,
            },
          });
        }
        return;
      }
      if (m.op === "session.open") {
        recordTabSignal(frame.tabId, frame.origin, "probed");
        opening ??= open()
          .catch((e) => {
            if (e.message === "SIGNATURE_INVALID" && !warnedInvalidSignature) {
              warnedInvalidSignature = true;
              // Informational only: the rejected session can never be resumed.
              void promptUser(frame, m.op, {}, ctl.signal, null).catch(
                () => {},
              );
            }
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
        recordTabSignal(frame.tabId, frame.origin, "connected");
        paint();
        reply({ ok: true, result: id });
        return;
      }
      if (!host || !sessionId || sessionId !== m.sessionId)
        throw Error("SESSION_EXPIRED");
      if (spec["x-gesture"]) {
        const active = await chrome.tabs.get(frame.tabId);
        if (
          !active.active ||
          !(await chrome.windows.get(active.windowId)).focused
        )
          throw Error("INACTIVE_TAB");
        if (closed || ctl.signal.aborted || !host || m.sessionId !== sessionId)
          throw Error("SESSION_EXPIRED");
      }
      const h = host,
        meta = { id: m.id, sessionId, operationKey: m.operationKey };
      if (m.op === "fs.select") {
        // A timed-out picker must never grant access to a later request.
        ctl.signal.addEventListener(
          "abort",
          () => {
            if (host === h && !closed) {
              host.end();
              host = undefined;
              sessionId = "";
            }
          },
          { once: true },
        );
      }
      const extra = spec["x-permission"] !== "session";
      let result;
      let lastGrantSource: string | undefined;
      let lastDecision: string | undefined;
      const invoke = async (decision?: string, revision?: string) => {
        if (extra) {
          inFlight++;
          if (decision === "once" || decision === "always") touch();
        }
        lastDecision = decision;
        try {
          const { result: value, grantSource } = await h.callWithMeta(
            m.op,
            m.params,
            {
              ...meta,
              decision,
              revision,
            },
          );
          lastGrantSource = grantSource;
          if (extra) touch();
          return value;
        } finally {
          if (extra) inFlight--;
          if (decision || spec["x-updates-status"]) statusChanged();
        }
      };
      const ask = async (challenge: Challenge) => {
        port.postMessage({ bridge: "websharp.pending", id: m.id });
        const choice = await promptUser(
          frame,
          m.op,
          m.params,
          ctl.signal,
          challenge,
        );
        await valid();
        if (h !== host || meta.sessionId !== sessionId)
          throw Error("SESSION_EXPIRED");
        return choice;
      };
      // Both challenges precede execution. Never replay a completed operation.
      const request = async () => {
        try {
          return await invoke();
        } catch (e) {
          const c = (e as { challenge?: Challenge }).challenge;
          if (!c?.review || !c.revision) throw e;
          const choice = await ask(c);
          await h.call(
            "grant.review",
            { choice },
            { sessionId: meta.sessionId, revision: c.revision },
          );
          if (choice === "reject") throw Error("DENIED");
          await valid();
          return invoke();
        }
      };
      try {
        result = await request();
      } catch (e) {
        const c = (e as { challenge?: Challenge }).challenge;
        if (!c?.revision || c.review) throw e;
        result = await invoke(await ask(c), c.revision);
      }
      if (extra) {
        const outcome: AuditSource = lastGrantSource
          ? normalizeAuditSource(lastGrantSource)
          : lastDecision === "once"
            ? "once"
            : lastDecision === "always"
              ? "remembered"
              : "implicit";
        auditRecorder.record({
          site: peer.grantOrigin ?? frame.origin,
          category: spec["x-permission"] as PermissionGroup,
          op: m.op,
          params: m.params,
          outcome,
        });
      }
      if (m.op === "session.info") rememberIdentity(result);
      if (m.op === "session.close") {
        host.end();
        host = undefined;
        sessionId = "";
      }
      reply({ ok: true, result });
    } catch (e) {
      const code = (e as Error).message;
      const detail = (e as { detail?: string }).detail;
      if (["NOT_CONNECTED", "HOST_MISSING"].includes(code)) {
        health = "error";
        paint();
      }
      const errSpec = operations.get(m.op);
      if (
        errSpec &&
        errSpec["x-permission"] !== "session" &&
        ["DENIED", "CANCELLED", "SANDBOX_RESTRICTED"].includes(code)
      ) {
        auditRecorder.record({
          site: peer.grantOrigin ?? frame.origin,
          category: errSpec["x-permission"] as PermissionGroup,
          op: m.op,
          params: m.params,
          outcome: "denied",
        });
      }
      reply({
        ok: false,
        error: detail ? { code, message: detail } : { code },
      });
    } finally {
      requests.delete(m.id);
    }
  });
});
const auditRecorder = createAuditRecorder({
  storage: {
    get: (keys) => chrome.storage.local.get(keys),
    set: (items) => chrome.storage.local.set(items),
  },
  uuid,
});
// Migrate even when recording is paused and no app has made a request.
void auditRecorder.flush();

async function ui(m: any) {
  if (m.op === "audit.clear") {
    await auditRecorder.clear();
    return;
  }
  if (m.op === "audit.setPaused") {
    await auditRecorder.setPaused(m.paused === true);
    return;
  }
  if (m.op === "endPage") {
    const peer = peers.get(m.doc);
    if (!peer) throw Error("SESSION_EXPIRED");
    peer.reset(false);
    return;
  }
  if (m.op === "disconnect") {
    for (const peer of peers.values()) peer.reset(false);
    return;
  }
  if (["revoke", "mode", "localAccess", "policy", "release"].includes(m.op)) {
    if (!m.origin || grantKey(m.origin) !== m.origin) throw Error("DENIED");
    const frame = { origin: m.origin };
    if (m.op === "policy" || m.op === "release") {
      let converted: string | undefined;
      if (m.op === "policy") {
        const saved = await admin(
          "grant.policy",
          {
            category: m.category, policy: m.policy, stop: m.stop === true,
            ...(m.fromMode ? { fromMode: m.fromMode } : {}),
          },
          frame,
        );
        converted = saved?.origin;
      } else await admin("grant.release", { id: m.id }, frame);
      for (const prompt of prompts.values()) {
        const peer = peers.get(prompt.frame.doc);
        if (prompt.frame.origin === m.origin || peer?.grantOrigin === m.origin)
          prompt.finish("cancel");
      }
      if (converted) {
        for (const peer of peers.values()) {
          if (peer.origin === m.origin || peer.grantOrigin === converted)
            peer.reset(true);
        }
      }
      return;
    }
    let resolvedGrantOrigin = m.origin;
    if (m.op === "mode") {
      if (!["full", "basic", "blocked"].includes(m.mode)) throw Error("DENIED");
      const saved = await admin("grant.approve", {
        mode: m.mode,
        ...(m.resetCategories === true ? { resetCategories: true } : {}),
      }, frame);
      if (typeof saved?.origin === "string") resolvedGrantOrigin = saved.origin;
    } else if (m.op === "localAccess") {
      if (!["none", "sandbox", "global"].includes(m.localAccess))
        throw Error("DENIED");
      const saved = await admin(
        "grant.localAccess",
        { localAccess: m.localAccess, stop: m.stop === true },
        frame,
      );
      if (typeof saved?.origin === "string") resolvedGrantOrigin = saved.origin;
    } else await admin("grant.revoke", { stop: !!m.stop }, frame);
    for (const prompt of prompts.values()) {
      const peer = peers.get(prompt.frame.doc);
      if (
        prompt.frame.origin === m.origin ||
        peer?.grantOrigin === m.origin ||
        peer?.grantOrigin === resolvedGrantOrigin
      )
        prompt.finish("cancel");
    }
    for (const peer of peers.values())
      if (
        peer.origin === m.origin ||
        peer.grantOrigin === m.origin ||
        peer.grantOrigin === resolvedGrantOrigin
      )
        peer.reset(
          (m.op === "mode" && m.mode !== "blocked") || m.op === "localAccess",
        );
    return;
  }
  if (m.op === "tab.status") {
    const tabId = typeof m.tabId === "number" ? m.tabId : -1;
    const info = tabId >= 0 ? tabPresence.get(tabId) : undefined;
    // Resolve exact verified document id and (for local files) grantOrigin.
    let grantOrigin: string | undefined;
    let doc: string | undefined;
    if (info) {
      const frame = await current(tabId).catch(() => undefined);
      if (frame) {
        const peer = peers.get(frame.doc);
        if (frame.origin === info.origin && peer?.origin === frame.origin) {
          doc = frame.doc;
          if (info.origin.startsWith("file:")) grantOrigin = peer.grantOrigin;
        }
      }
    }
    return {
      doc,
      grantOrigin,
      detected: !!info,
      signal: info?.signal ?? "none",
      origin: info?.origin ?? "",
    };
  }
  if (["admin.status", "admin.logs", "admin.stop"].includes(m.op))
    return admin(m.op, m.params);
  throw Error("DENIED");
}
chrome.runtime.onMessage.addListener((m, s, respond) => {
  if (s.id !== chrome.runtime.id) return;
  if (
    m?.op === "tab.signal" &&
    s.tab?.id != null &&
    !s.tab.incognito &&
    s.frameId === 0
  ) {
    const origin = siteKey(s.url ?? s.tab.url);
    if (m.signal === "clear") {
      clearTabSignal(s.tab.id);
    } else if (origin && (m.signal === "meta" || m.signal === "sdk")) {
      recordTabSignal(s.tab.id, origin, m.signal);
    }
    respond({ ok: true });
    return;
  }
  if (
    !s.url ||
    !["popup", "dashboard"].some(
      (n) => s.url!.split("#")[0] === chrome.runtime.getURL(n + ".html"),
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
