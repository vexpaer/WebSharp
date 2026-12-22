import schema from "../../contracts/request.schema.json";
import type {
  Session,
  SessionInfo,
  SessionEventMap,
  ProbeResult,
  JobInfo,
  Terminal,
  CallOptions,
  LaunchOptions,
  Service,
  ServiceInfo,
  SystemSnapshot,
} from "./types";
import {
  PositronError,
  networkResponse,
  readable,
  writable,
  type Ticket,
} from "./pb";
export type * from "./types";
export { PositronError };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const defaultCapabilities = schema.properties.op.oneOf.map((o) => o.const);

function isSupportedLocalPath(pathname: string) {
  if (/%(?:00|2f|5c)/i.test(pathname)) return false;
  if (!/\.html?$/i.test(pathname)) return false;
  if (pathname.split("/").includes("..")) return false;
  const isWindowsDrive = /^\/[a-z]:\/.+$/i.test(pathname);
  const isPosixAbs =
    pathname.startsWith("/") &&
    !pathname.startsWith("//") &&
    pathname.length > 6 &&
    pathname[2] !== ":";
  return isWindowsDrive || isPosixAbs;
}

function isSupportedDocument() {
  if (typeof window === "undefined" || self !== top) return false;
  if (location.protocol === "https:") return true;
  if (location.protocol === "file:") {
    try {
      const url = new URL(location.href);
      return !url.host && isSupportedLocalPath(url.pathname);
    } catch {
      return false;
    }
  }
  return false;
}

/** Fast, side-effect-free readiness check that never triggers a permission popup. */
export function probe(options: CallOptions = {}): Promise<ProbeResult> {
  if (!isSupportedDocument()) {
    return Promise.resolve({
      available: false,
      extensionInstalled: false,
      hostConnected: false,
      reason: "UNSUPPORTED_CONTEXT",
    });
  }
  return new Promise((resolve) => {
    const id = crypto.randomUUID(),
      origin = location.origin,
      local = location.protocol === "file:";
    let settled = false;
    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      removeEventListener("message", listener);
      options.signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    const abort = () => {
      window.postMessage(
        { bridge: "positron.cancel", id },
        local ? "/" : origin,
      );
      finish({
        available: false,
        extensionInstalled: false,
        hostConnected: false,
        reason: "CANCELLED",
      });
    };
    const timer = setTimeout(
      () =>
        finish({
          available: false,
          extensionInstalled: false,
          hostConnected: false,
          reason: "EXTENSION_NOT_INSTALLED",
        }),
      options.timeoutMs ?? 800,
    );
    function listener(e: MessageEvent) {
      const m = e.data;
      if (
        e.source === window &&
        (local
          ? ["null", "file://"].includes(e.origin)
          : e.origin === origin) &&
        m?.id === id &&
        m.bridge === "positron.response"
      ) {
        if (m.ok && m.result && typeof m.result === "object") {
          finish({
            extensionInstalled: true,
            hostConnected: Boolean(m.result.hostConnected ?? true),
            ...m.result,
            available: Boolean(m.result.available),
          });
        } else {
          const code = m.error?.code ?? "INTERNAL";
          finish({
            available: false,
            extensionInstalled: true,
            hostConnected: false,
            reason: code === "DENIED" ? "NOT_SUPPORTED" : code,
          });
        }
      }
    }
    if (options.signal?.aborted) return abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    addEventListener("message", listener);
    window.postMessage(
      {
        bridge: "positron.request",
        v: schema.properties.v.const,
        type: "request",
        id,
        op: "session.probe",
        params: {},
        sessionId: "",
      },
      local ? "/" : origin,
    );
  });
}

export async function connect(options: CallOptions = {}): Promise<Session> {
  if (!isSupportedDocument()) throw new PositronError("NOT_CONNECTED");
  let sessionId = "";
  let knownCapabilities = new Set<string>(defaultCapabilities);
  let closed = false;
  const listeners: {
    [K in keyof SessionEventMap]: Set<(payload: SessionEventMap[K]) => void>;
  } = {
    state: new Set(),
    close: new Set(),
    revoked: new Set(),
  };
  function emit<K extends keyof SessionEventMap>(
    event: K,
    payload: SessionEventMap[K],
  ) {
    for (const fn of Array.from(listeners[event])) {
      try {
        fn(payload);
      } catch {
        /* Isolate subscriber errors. */
      }
    }
  }
  const localDoc = location.protocol === "file:";
  const docOrigin = location.origin;
  const stateListener = (e: MessageEvent) => {
    if (
      e.source === window &&
      (localDoc
        ? ["null", "file://"].includes(e.origin)
        : e.origin === docOrigin) &&
      e.data?.bridge === "positron.state"
    ) {
      const refresh = e.data.refresh === true;
      emit("state", { refresh });
      emit("revoked", { refresh });
      if (!closed) {
        closed = true;
        removeEventListener("message", stateListener);
        emit("close", { reason: "REVOKED" });
      }
    }
  };
  function rpc<T>(
    op: string,
    params: unknown = {},
    call: LaunchOptions = {},
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID(),
        origin = location.origin,
        local = location.protocol === "file:";
      const done = (code?: string, value?: T) => {
        clearTimeout(timer);
        removeEventListener("message", listener);
        call.signal?.removeEventListener("abort", abort);
        if (code)
          reject(
            new PositronError(
              code,
              code === "NOT_CONNECTED"
                ? "Positron is unavailable. Check the extension and site access."
                : code,
              id,
            ),
          );
        else resolve(value!);
      };
      const cancel = () =>
        window.postMessage(
          { bridge: "positron.cancel", id },
          local ? "/" : origin,
        );
      const abort = () => {
        cancel();
        done("CANCELLED");
      };
      const timeout = () => {
        cancel();
        done(
          op === "session.open"
            ? "NOT_CONNECTED"
            : /spawn|shell|launch|terminal.open|fs.(move|remove|mkdir)/.test(op)
              ? "COMMIT_UNKNOWN"
              : "TIMEOUT",
        );
      };
      let timer = setTimeout(
        timeout,
        call.timeoutMs ??
          (op === "session.open" ? 5000 : op === "fs.select" ? 120000 : 10000),
      );
      function listener(e: MessageEvent) {
        const m = e.data;
        if (
          e.source === window &&
          (local
            ? ["null", "file://"].includes(e.origin)
            : e.origin === origin) &&
          m?.id === id
        ) {
          if (m.bridge === "positron.pending" && call.timeoutMs === undefined) {
            clearTimeout(timer);
            timer = setTimeout(timeout, op === "fs.select" ? 240000 : 125000);
          }
          if (m.bridge === "positron.response")
            done(m.ok ? undefined : (m.error?.code ?? "INTERNAL"), m.result);
        }
      }
      if (call.signal?.aborted) return abort();
      call.signal?.addEventListener("abort", abort, { once: true });
      addEventListener("message", listener);
      window.postMessage(
        {
          bridge: "positron.request",
          v: schema.properties.v.const,
          type: "request",
          id,
          op,
          params,
          sessionId,
          operationKey: call.operationKey,
        },
        local ? "/" : origin,
      );
    });
  }
  sessionId = await rpc<string>("session.open", {}, options);
  addEventListener("message", stateListener);
  try {
    const initial = await rpc<SessionInfo>("session.info", {}, options);
    if (Array.isArray(initial?.capabilities))
      knownCapabilities = new Set(initial.capabilities);
  } catch {
    /* Keep schema capability fallback if connected to a minimal mock bridge. */
  }
  async function* packets(ticket: Ticket, signal?: AbortSignal) {
    const reader = (await readable(ticket, signal)).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  function job(id: string): Terminal {
    return {
      id,
      info: () => rpc("job.get", { id }),
      async wait({ signal, timeoutMs } = {}) {
        const deadline =
          timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
        const combined =
          deadline && signal
            ? AbortSignal.any([signal, deadline])
            : (deadline ?? signal);
        try {
          const ticket = await rpc<Ticket>(
            "job.wait",
            { id },
            { signal: combined },
          );
          for await (const data of packets(ticket, combined))
            return JSON.parse(new TextDecoder().decode(data)) as JobInfo;
          throw new PositronError("STREAM_CLOSED");
        } catch (error) {
          if (deadline?.aborted && !signal?.aborted)
            throw new PositronError("TIMEOUT");
          throw error;
        }
      },
      async *output({ signal, channel, from, follow } = {}) {
        const ticket = await rpc<Ticket>(
          "job.output.open",
          { id, channel, from, follow },
          { signal },
        );
        const channels = ["stdout", "stderr", "pty"] as const;
        for await (const data of packets(ticket, signal)) {
          if (data.byteLength <= 9 || data[0] >= channels.length)
            throw new PositronError("INVALID_ARGUMENT");
          const offset = new DataView(
            data.buffer,
            data.byteOffset,
          ).getBigUint64(1, true);
          yield {
            channel: channels[data[0]],
            offset: String(offset),
            bytes: data.subarray(9),
          };
        }
      },
      async openStdin(signal) {
        return writable(
          await rpc("job.input.open", { id }, { signal }),
          signal,
        );
      },
      async write(bytes) {
        const w = (await this.openStdin()).getWriter();
        await w.write(
          typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes,
        );
        await w.close();
      },
      closeStdin: () => rpc("job.closeStdin", { id }),
      stop: (o) => rpc("job.stop", { id, ...o }),
      resize: (cols, rows) => rpc("terminal.resize", { id, cols, rows }),
    };
  }
  function service(id: string): Service {
    return {
      id,
      info: () => rpc("service.get", { id }),
      stop: (o) => rpc("service.stop", { id, ...o }),
      async openChannel(o) {
        const t = await rpc<{ read: Ticket; write: Ticket }>(
          "service.channel.open",
          { id },
          o,
        );
        const input = await readable(t.read, o?.signal);
        try {
          return {
            readable: input,
            writable: await writable(t.write, o?.signal),
          };
        } catch (error) {
          await input.cancel().catch(() => {});
          throw error;
        }
      },
    };
  }
  return {
    async info() {
      const info = await rpc<SessionInfo>("session.info");
      if (Array.isArray(info?.capabilities))
        knownCapabilities = new Set(info.capabilities);
      return info;
    },
    has: (capability: string) => knownCapabilities.has(capability),
    on(event, listener) {
      listeners[event].add(listener);
      return () => {
        listeners[event].delete(listener);
      };
    },
    async disconnect() {
      try {
        await rpc("session.close");
      } finally {
        if (!closed) {
          closed = true;
          removeEventListener("message", stateListener);
          emit("close", { reason: "DISCONNECTED" });
        }
      }
    },
    network: {
      async fetch(url, options = {}) {
        const { method = "GET", body = "", bearer = "", signal } = options;
        if (
          typeof body !== "string" ||
          typeof bearer !== "string" ||
          (method === "GET" && body) ||
          /[^\x21-\x7e]/.test(bearer) ||
          bearer.length > 8192
        )
          throw new PositronError("INVALID_ARGUMENT");
        const payload = new TextEncoder().encode(
          JSON.stringify({ bearer, body }),
        );
        if (payload.byteLength > 1048576)
          throw new PositronError("RESOURCE_EXHAUSTED");
        const ticket = await rpc<Ticket>(
          "network.open",
          { url: new URL(url).href, method },
          { signal },
        );
        return networkResponse(ticket, payload, signal);
      },
    },
    process: {
      spawn: async (p, o) =>
        job((await rpc<JobInfo>("process.spawn", p, o)).id),
      shell: async (p, o) =>
        job((await rpc<JobInfo>("process.shell", p, o)).id),
    },
    terminal: {
      open: async (p, o) => job((await rpc<JobInfo>("terminal.open", p, o)).id),
    },
    jobs: {
      get: async (id) => job((await rpc<JobInfo>("job.get", { id })).id),
      list: (p) => rpc("job.list", p),
      forget: (id) => rpc("job.forget", { id }),
    },
    services: {
      launch: async (p, o) =>
        service((await rpc<ServiceInfo>("service.launch", p, o)).id),
      get: async (id) =>
        service((await rpc<ServiceInfo>("service.get", { id })).id),
      list: () => rpc("service.list"),
    },
    fs: {
      select: (p) => rpc("fs.select", p),
      stat: (ref) => rpc("fs.stat", { ref }),
      list: (ref, p) => rpc("fs.list", { ref, ...p }),
      mkdir: (ref, p) => rpc("fs.mkdir", { ref, ...p }),
      remove: (ref, p) => rpc("fs.remove", { ref, ...p }),
      move: (from, to, p) => rpc("fs.move", { from, to, ...p }),
      async read(ref, { signal, ...p } = {}) {
        return readable(
          await rpc("fs.read.open", { ref, ...p }, { signal }),
          signal,
        );
      },
      async write(ref, { signal, ...p }) {
        return writable(
          await rpc("fs.write.open", { ref, ...p }, { signal }),
          signal,
        );
      },
      async *watch(ref, { recursive, signal } = {}) {
        const ticket = await rpc<Ticket>(
          "fs.watch.subscribe",
          { ref, recursive },
          { signal },
        );
        const decoder = new TextDecoder();
        for await (const data of packets(ticket, signal))
          yield JSON.parse(decoder.decode(data));
      },
    },
    environment: {
      resolve: (tool) => rpc("environment.resolve", { tool }),
      inspect: () => rpc("environment.inspect"),
    },
    system: {
      snapshot: () => rpc("system.snapshot"),
      async *watch(signal) {
        while (!signal?.aborted) {
          yield await rpc<SystemSnapshot>("system.snapshot");
          await sleep(1000);
        }
      },
    },
  };
}

// A hidden tab should never open an authorization window over another tab.
export function autoConnect(
  update: (s: Session | undefined, level: "basic" | "full" | "") => void,
) {
  let generation = 0,
    pending = false,
    waiting = true;
  const attempt = async () => {
    if (document.hidden || !waiting || pending) return;
    const id = generation;
    pending = true;
    try {
      const session = await connect();
      const { mode } = await session.info();
      if (id === generation) {
        waiting = false;
        update(session, mode);
      }
    } catch (e) {
      if (id === generation)
        waiting = [
          "INACTIVE_TAB",
          "BUSY",
          "HOST_MISSING",
          "NOT_CONNECTED",
        ].includes((e as { code?: string }).code ?? "");
    } finally {
      if (id === generation) pending = false;
    }
  };
  const reset = (refresh: boolean) => {
    generation++;
    pending = false;
    waiting = refresh;
    update(undefined, "");
    if (refresh) void attempt();
  };
  const state = (e: MessageEvent) => {
    if (e.source === window && e.data?.bridge === "positron.state")
      reset(e.data.refresh === true);
  };
  const restore = (e: PageTransitionEvent) => {
    if (e.persisted) reset(true);
  };
  window.addEventListener("message", state);
  window.addEventListener("pageshow", restore);
  document.addEventListener("visibilitychange", attempt);
  void attempt();
  return () => {
    generation++;
    document.removeEventListener("visibilitychange", attempt);
    window.removeEventListener("message", state);
    window.removeEventListener("pageshow", restore);
  };
}
