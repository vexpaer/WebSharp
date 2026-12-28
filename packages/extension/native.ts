import { protectStorage } from "./browser";
import { protocolVersion } from "./protocol";
import { portInfo, watchManager } from "./manager";

type Args = Record<string, unknown>;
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
export function native() {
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
    .then((c) => send("hello", {}, { ...c, ...portInfo() }))
    .then(({ result: r }) => {
      if (r.protocol !== protocolVersion) throw Error("VERSION_MISMATCH");
      void watchManager();
    });
  void ready.catch(() => {});
  return {
    async call(op: string, params?: unknown, meta?: Args) {
      await ready;
      const reply = await send(op, params, meta);
      if (op === "admin.status") void watchManager();
      return reply.result;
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
