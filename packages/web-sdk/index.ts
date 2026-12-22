import schema from "../../contracts/request.schema.json";
import type {
  Session,
  SessionInfo,
  SessionEventMap,
  ProbeResult,
  JobInfo,
  Proc,
  FileHandle,
  PathRef,
  CallOptions,
  CompanionConfig,
  ConnectOptions,
  LaunchOptions,
  Service,
  ServiceInfo,
  SystemSnapshot,
} from "./types";
import {
  PositronError,
  MuxClient,
  networkResponse,
  readable,
  writable,
  type Ticket,
} from "./pb";
export type * from "./types";
export { PositronError };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const defaultCapabilities = schema.properties.op.oneOf.map((o) => o.const);
const INLINE_IO_CHUNK = 131072;

function toBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i += 0x8000) {
    bin += String.fromCharCode(
      ...bytes.subarray(i, Math.min(i + 0x8000, bytes.byteLength)),
    );
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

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

type ControlTransport = {
  send(msg: Record<string, unknown>): void;
  subscribe(fn: (msg: any) => void): () => void;
  close(): void;
};

function resolveCompanion(
  explicit?: CompanionConfig,
): CompanionConfig | undefined {
  if (explicit) return explicit;
  const g = globalThis as typeof globalThis & {
    __POSITRON_COMPANION__?: CompanionConfig;
  };
  return g.__POSITRON_COMPANION__;
}

function validateCompanionUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new PositronError("INVALID_ARGUMENT");
  }
  const loopback =
    u.hostname === "127.0.0.1" ||
    u.hostname === "localhost" ||
    u.hostname === "[::1]";
  if (u.protocol === "wss:" || (u.protocol === "ws:" && loopback)) {
    return u.href;
  }
  throw new PositronError("INVALID_ARGUMENT");
}

function createWindowTransport(
  origin: string,
  local: boolean,
): ControlTransport {
  return {
    send(msg) {
      window.postMessage(msg, local ? "/" : origin);
    },
    subscribe(fn) {
      const listener = (e: MessageEvent) => {
        if (
          e.source === window &&
          (local
            ? ["null", "file://"].includes(e.origin)
            : e.origin === origin) &&
          e.data &&
          typeof e.data === "object"
        ) {
          fn(e.data);
        }
      };
      addEventListener("message", listener);
      return () => removeEventListener("message", listener);
    },
    close() {},
  };
}

function createCompanionTransport(
  cfg: CompanionConfig,
  origin: string,
): ControlTransport {
  const url = validateCompanionUrl(cfg.url);
  if (!cfg.token || typeof cfg.token !== "string") {
    throw new PositronError("INVALID_ARGUMENT");
  }
  const subscribers = new Set<(msg: any) => void>();
  const queued: string[] = [];
  let ws: WebSocket | undefined;
  let open = false;
  let closed = false;

  const ensureSocket = () => {
    if (ws || closed) return;
    ws = new WebSocket(url);
    ws.onopen = () => {
      open = true;
      ws?.send(
        JSON.stringify({ type: "companion.auth", token: cfg.token, origin }),
      );
      while (queued.length > 0 && ws?.readyState === WebSocket.OPEN) {
        ws.send(queued.shift()!);
      }
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const parsed = JSON.parse(ev.data);
        for (const fn of Array.from(subscribers)) fn(parsed);
      } catch {
        /* Ignore malformed control frames. */
      }
    };
    ws.onclose = () => {
      open = false;
      ws = undefined;
      if (!closed) {
        for (const fn of Array.from(subscribers)) {
          fn({ bridge: "positron.state", refresh: false });
        }
      }
    };
    ws.onerror = () => {
      /* onclose follows immediately */
    };
  };

  return {
    send(msg) {
      if (closed) return;
      ensureSocket();
      const raw = JSON.stringify(msg);
      if (open && ws?.readyState === WebSocket.OPEN) ws.send(raw);
      else queued.push(raw);
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    close() {
      if (closed) return;
      closed = true;
      queued.length = 0;
      subscribers.clear();
      try {
        ws?.close();
      } catch {
        /* Ignore close errors. */
      }
      ws = undefined;
    },
  };
}

/** Fast, side-effect-free readiness check that never triggers a permission popup. */
export function probe(options: ConnectOptions = {}): Promise<ProbeResult> {
  if (!isSupportedDocument()) {
    return Promise.resolve({
      available: false,
      extensionInstalled: false,
      hostConnected: false,
      reason: "UNSUPPORTED_CONTEXT",
    });
  }
  const origin = location.origin;
  const local = location.protocol === "file:";
  const companion = resolveCompanion(options.companion);
  let transport: ControlTransport;
  try {
    transport = companion
      ? createCompanionTransport(companion, origin)
      : createWindowTransport(origin, local);
  } catch (e) {
    return Promise.resolve({
      available: false,
      extensionInstalled: false,
      hostConnected: false,
      reason: (e as { code?: string }).code ?? "INVALID_ARGUMENT",
    });
  }
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    let settled = false;
    let unsubscribe = () => {};
    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      transport.close();
      options.signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    const abort = () => {
      transport.send({ bridge: "positron.cancel", id });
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
          reason: companion ? "HOST_MISSING" : "EXTENSION_NOT_INSTALLED",
        }),
      options.timeoutMs ?? 800,
    );
    unsubscribe = transport.subscribe((m) => {
      if (m?.id === id && m.bridge === "positron.response") {
        if (m.ok && m.result && typeof m.result === "object") {
          finish({
            extensionInstalled: !companion,
            hostConnected: Boolean(m.result.hostConnected ?? true),
            ...m.result,
            available: Boolean(m.result.available),
          });
        } else {
          const code = m.error?.code ?? "INTERNAL";
          finish({
            available: false,
            extensionInstalled: !companion,
            hostConnected: false,
            reason: code === "DENIED" ? "NOT_SUPPORTED" : code,
          });
        }
      }
    });
    if (options.signal?.aborted) return abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    transport.send({
      bridge: "positron.request",
      v: schema.properties.v.const,
      type: "request",
      id,
      op: "session.probe",
      params: {},
      sessionId: "",
    });
  });
}

export async function connect(options: ConnectOptions = {}): Promise<Session> {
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
  const companion = resolveCompanion(options.companion);
  const transport = companion
    ? createCompanionTransport(companion, docOrigin)
    : createWindowTransport(docOrigin, localDoc);

  let unsubState = () => {};
  unsubState = transport.subscribe((m) => {
    if (m?.bridge === "positron.state") {
      const refresh = m.refresh === true;
      emit("state", { refresh });
      emit("revoked", { refresh });
      if (!closed) {
        closed = true;
        mux.close();
        unsubState();
        transport.close();
        emit("close", { reason: "REVOKED" });
      }
    }
  });
  function rpc<T>(
    op: string,
    params: unknown = {},
    call: LaunchOptions = {},
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      let unsub = () => {};
      const done = (code?: string, value?: T, message?: string) => {
        clearTimeout(timer);
        unsub();
        call.signal?.removeEventListener("abort", abort);
        if (code)
          reject(
            new PositronError(
              code,
              code === "NOT_CONNECTED"
                ? "Positron is unavailable. Check the extension and site access."
                : message || code,
              id,
            ),
          );
        else resolve(value!);
      };
      const cancel = () => transport.send({ bridge: "positron.cancel", id });
      const abort = () => {
        cancel();
        done("CANCELLED");
      };
      const timeout = () => {
        cancel();
        done(
          op === "session.open"
            ? "NOT_CONNECTED"
            : /spawn|shell|launch|proc\.start|terminal\.open|fs\.(move|remove|mkdir)/.test(
                  op,
                )
              ? "COMMIT_UNKNOWN"
              : "TIMEOUT",
        );
      };
      let timer = setTimeout(
        timeout,
        call.timeoutMs ??
          (op === "session.open"
            ? 5000
            : op === "fs.select"
              ? 120000
              : op === "artifact.ensure"
                ? 300000
                : 10000),
      );
      unsub = transport.subscribe((m) => {
        if (m?.id === id) {
          if (m.bridge === "positron.pending" && call.timeoutMs === undefined) {
            clearTimeout(timer);
            timer = setTimeout(
              timeout,
              op === "artifact.ensure"
                ? 420000
                : op === "fs.select"
                  ? 240000
                  : 125000,
            );
          }
          if (m.bridge === "positron.response")
            done(
              m.ok ? undefined : (m.error?.code ?? "INTERNAL"),
              m.result,
              typeof m.error?.message === "string"
                ? m.error.message
                : undefined,
            );
        }
      });
      if (call.signal?.aborted) return abort();
      call.signal?.addEventListener("abort", abort, { once: true });
      transport.send({
        bridge: "positron.request",
        v: schema.properties.v.const,
        type: "request",
        id,
        op,
        params,
        sessionId,
        operationKey: call.operationKey,
      });
    });
  }
  const mux = new MuxClient(() => rpc<Ticket>("session.mux.open"));
  const activeMux = () =>
    knownCapabilities.has("session.mux.open") ? mux : undefined;
  try {
    sessionId = await rpc<string>("session.open", {}, options);
  } catch (err) {
    unsubState();
    transport.close();
    throw err;
  }
  try {
    const initial = await rpc<SessionInfo>("session.info", {}, options);
    if (Array.isArray(initial?.capabilities))
      knownCapabilities = new Set(initial.capabilities);
  } catch {
    /* Keep schema capability fallback if connected to a minimal mock bridge. */
  }
  async function* packets(ticket: Ticket, signal?: AbortSignal) {
    const reader = (await readable(ticket, signal, activeMux())).getReader();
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
  function openFramedChannel(id: string, o?: CallOptions) {
    return (async () => {
      const t = await rpc<{ read: Ticket; write: Ticket }>(
        "service.channel.open",
        { id },
        o,
      );
      const input = await readable(t.read, o?.signal, activeMux());
      try {
        return {
          readable: input,
          writable: await writable(t.write, o?.signal, activeMux()),
        };
      } catch (error) {
        await input.cancel().catch(() => {});
        throw error;
      }
    })();
  }
  function job(id: string): Proc {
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
          activeMux(),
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
      openChannel: (o) => openFramedChannel(id, o),
      forget: () => rpc("job.forget", { id }),
    };
  }
  function service(id: string): Service {
    return {
      id,
      info: () => rpc("service.get", { id }),
      stop: (o) => rpc("service.stop", { id, ...o }),
      openChannel: (o) => openFramedChannel(id, o),
    };
  }
  function childRef(parent: PathRef, relativePath: string): PathRef {
    const cleanRel = relativePath.replace(/^\/+/, "");
    if (parent.selectionId) {
      return { root: `selection:${parent.selectionId}`, path: cleanRel };
    }
    if (parent.root && parent.root !== "host") {
      const base = parent.path.replace(/\/+$/, "");
      return {
        root: parent.root,
        path: base ? (cleanRel ? `${base}/${cleanRel}` : base) : cleanRel,
      };
    }
    const sep = parent.path.includes("\\") ? "\\" : "/";
    const base = parent.path.replace(/[\\/]+$/, "");
    const rel = cleanRel.replace(/\//g, sep);
    return {
      ...(parent.root ? { root: parent.root } : {}),
      path: base ? (rel ? `${base}${sep}${rel}` : base) : rel,
    };
  }
  function fileHandle(handleId: string, initialSize: string): FileHandle {
    let currentSize = initialSize;
    return {
      id: handleId,
      get size() {
        return currentSize;
      },
      async readAt(offset, length, call) {
        let pos = BigInt(offset);
        let remaining = Math.max(0, Math.floor(length));
        if (remaining === 0) return { bytes: new Uint8Array(0), eof: false };
        const parts: Uint8Array[] = [];
        let total = 0;
        let eof = false;
        while (remaining > 0) {
          const want = Math.min(remaining, INLINE_IO_CHUNK);
          const res = await rpc<{
            data: string;
            bytesRead: number;
            eof: boolean;
          }>(
            "fs.readAt",
            { handleId, offset: pos.toString(), length: want },
            call,
          );
          const chunk = fromBase64(res.data);
          if (chunk.byteLength > 0) {
            parts.push(chunk);
            total += chunk.byteLength;
            pos += BigInt(chunk.byteLength);
            remaining -= chunk.byteLength;
          }
          eof = res.eof;
          if (eof || chunk.byteLength === 0) break;
        }
        if (parts.length === 0) return { bytes: new Uint8Array(0), eof };
        if (parts.length === 1) return { bytes: parts[0], eof };
        const merged = new Uint8Array(total);
        let cursor = 0;
        for (const p of parts) {
          merged.set(p, cursor);
          cursor += p.byteLength;
        }
        return { bytes: merged, eof };
      },
      async writeAt(offset, data, opts = {}) {
        const bytes =
          typeof data === "string" ? new TextEncoder().encode(data) : data;
        let pos = BigInt(offset);
        let written = 0;
        if (bytes.byteLength === 0) {
          const res = await rpc<{ bytesWritten: number; size: string }>(
            "fs.writeAt",
            {
              handleId,
              offset: pos.toString(),
              data: "",
              sync: opts.sync === true,
              ...(opts.truncate !== undefined
                ? { truncate: BigInt(opts.truncate).toString() }
                : {}),
            },
            { signal: opts.signal },
          );
          currentSize = res.size;
          return res;
        }
        for (let i = 0; i < bytes.byteLength; i += INLINE_IO_CHUNK) {
          const slice = bytes.subarray(
            i,
            Math.min(i + INLINE_IO_CHUNK, bytes.byteLength),
          );
          const last = i + INLINE_IO_CHUNK >= bytes.byteLength;
          const res = await rpc<{ bytesWritten: number; size: string }>(
            "fs.writeAt",
            {
              handleId,
              offset: pos.toString(),
              data: toBase64(slice),
              sync: last && opts.sync === true,
              ...(last && opts.truncate !== undefined
                ? { truncate: BigInt(opts.truncate).toString() }
                : {}),
            },
            { signal: opts.signal },
          );
          written += res.bytesWritten;
          currentSize = res.size;
          pos += BigInt(slice.byteLength);
        }
        return { bytesWritten: written, size: currentSize };
      },
      close: () => rpc("fs.close", { handleId }),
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
        mux.close();
        if (!closed) {
          closed = true;
          unsubState();
          transport.close();
          emit("close", { reason: "DISCONNECTED" });
        }
      }
    },
    network: {
      async fetch(url, options = {}) {
        const {
          method = "GET",
          headers,
          body,
          bearer = "",
          redirect,
          proxy,
          signal,
        } = options;
        if (
          !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method) ||
          typeof bearer !== "string" ||
          /[^\x21-\x7e]/.test(bearer) ||
          bearer.length > 8192
        )
          throw new PositronError("INVALID_ARGUMENT");
        if (
          (method === "GET" || method === "HEAD") &&
          body !== undefined &&
          body !== ""
        )
          throw new PositronError("INVALID_ARGUMENT");

        let streamBody: Uint8Array | ReadableStream<Uint8Array> | undefined;
        const meta: Record<string, unknown> = { bearer };
        if (headers) meta.headers = headers;

        if (body === undefined) {
          meta.body = "";
        } else if (typeof body === "string") {
          const encoded = new TextEncoder().encode(body);
          if (encoded.byteLength <= 524288) {
            meta.body = body;
          } else {
            meta.body = "";
            meta.hasBody = true;
            streamBody = encoded;
          }
        } else if (
          body instanceof Uint8Array ||
          (typeof ReadableStream !== "undefined" &&
            body instanceof ReadableStream)
        ) {
          meta.body = "";
          meta.hasBody = true;
          streamBody = body;
        } else {
          throw new PositronError("INVALID_ARGUMENT");
        }

        const metaPayload = new TextEncoder().encode(JSON.stringify(meta));
        if (metaPayload.byteLength > 1048576)
          throw new PositronError("RESOURCE_EXHAUSTED");

        const openParams: Record<string, unknown> = {
          url: new URL(url).href,
          method,
        };
        if (redirect !== undefined) openParams.redirect = redirect;
        if (proxy !== undefined) openParams.proxy = proxy;

        const ticket = await rpc<Ticket>("network.open", openParams, {
          signal,
        });
        return networkResponse(
          ticket,
          metaPayload,
          streamBody,
          method,
          signal,
          activeMux(),
        );
      },
    },
    artifact: {
      ensure(opts, call) {
        const params: Record<string, unknown> = {
          url: new URL(opts.url).href,
          sha256: opts.sha256,
        };
        if (opts.format !== undefined) params.format = opts.format;
        if (opts.filename !== undefined) params.filename = opts.filename;
        if (opts.proxy !== undefined) params.proxy = opts.proxy;
        return rpc("artifact.ensure", params, call);
      },
      remove: (sha256) => rpc("artifact.remove", { sha256 }),
      list: () => rpc("artifact.list"),
    },
    proc: {
      start: async (p, o) => job((await rpc<JobInfo>("proc.start", p, o)).id),
      list: (p) => rpc("job.list", p),
      get: async (id) => job((await rpc<JobInfo>("job.get", { id })).id),
      forget: (id) => rpc("job.forget", { id }),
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
      child: childRef,
      async open(ref, { mode = "read", signal } = {}) {
        const opened = await rpc<{ handleId: string; size: string }>(
          "fs.open",
          { ref, mode },
          { signal },
        );
        return fileHandle(opened.handleId, opened.size);
      },
      stat: (ref) => rpc("fs.stat", { ref }),
      list: (ref, p) => rpc("fs.list", { ref, ...p }),
      mkdir: (ref, p) => rpc("fs.mkdir", { ref, ...p }),
      remove: (ref, p) => rpc("fs.remove", { ref, ...p }),
      move: (from, to, p) => rpc("fs.move", { from, to, ...p }),
      async read(ref, { signal, ...p } = {}) {
        return readable(
          await rpc("fs.read.open", { ref, ...p }, { signal }),
          signal,
          activeMux(),
        );
      },
      async write(ref, { signal, ...p }) {
        return writable(
          await rpc("fs.write.open", { ref, ...p }, { signal }),
          signal,
          activeMux(),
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

// Passively announce SDK presence to the local extension bridge (no session, no prompt, SSR-safe).
if (isSupportedDocument()) {
  try {
    window.postMessage(
      { bridge: "positron.presence", v: schema.properties.v.const },
      location.protocol === "file:" ? "/" : location.origin,
    );
  } catch {
    /* ignore */
  }
}
