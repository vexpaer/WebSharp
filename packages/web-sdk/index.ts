import type {
  Session,
  JobInfo,
  Terminal,
  CallOptions,
  Service,
  ServiceInfo,
  OutputEvent,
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
export async function connect(options: CallOptions = {}): Promise<Session> {
  if (
    typeof window === "undefined" ||
    self !== top ||
    !(
      location.protocol === "https:" ||
      (location.protocol === "file:" &&
        !location.host &&
        /^\/[a-z]:\/.+\.html?$/i.test(location.pathname))
    )
  )
    throw new PositronError("NOT_CONNECTED");
  let sessionId = "";
  function rpc<T>(
    op: string,
    params: unknown = {},
    call: CallOptions = {},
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
              ["NOT_CONNECTED", "AUTH_REQUIRED"].includes(code)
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
          v: 1,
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
  function job(id: string, tty = false): Terminal {
    return {
      id,
      info: () => rpc("job.get", { id }),
      async wait(o = {}) {
        const start = Date.now();
        while (true) {
          if (o.signal?.aborted) throw new PositronError("CANCELLED");
          if (o.timeoutMs !== undefined && Date.now() - start >= o.timeoutMs)
            throw new PositronError("TIMEOUT");
          const j = await this.info();
          if (!["starting", "queued", "running", "stopping"].includes(j.state))
            return j;
          await sleep(100);
        }
      },
      async *output(o = {}) {
        const channels: OutputEvent["channel"][] = o.channel
          ? [o.channel]
          : tty
            ? ["pty"]
            : ["stdout", "stderr"];
        const offsets = {
          stdout: o.from ?? "0",
          stderr: o.from ?? "0",
          pty: o.from ?? "0",
        };
        let finished = false;
        while (!o.signal?.aborted) {
          let data = false;
          for (const channel of channels) {
            let t: Ticket;
            try {
              t = await rpc(
                "job.output.open",
                { id, channel, from: offsets[channel] },
                { signal: o.signal },
              );
            } catch (e) {
              if (e instanceof PositronError && e.code === "NOT_FOUND")
                continue;
              throw e;
            }
            const reader = (await readable(t, o.signal)).getReader();
            let offset = t.offset!;
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                data = true;
                yield { channel, offset, bytes: value };
                offset = String(BigInt(offset) + BigInt(value.length));
                offsets[channel] = offset;
              }
            } finally {
              await reader.cancel().catch(() => {});
            }
          }
          if (data) continue;
          if (!o.follow || finished) break;
          finished = !["running", "starting", "stopping", "queued"].includes(
            (await this.info()).state,
          );
          if (!finished) await sleep(100);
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
        return {
          readable: await readable(t.read, o?.signal),
          writable: await writable(t.write, o?.signal),
        };
      },
    };
  }
  return {
    info: () => rpc("session.info"),
    disconnect: () => rpc("session.close"),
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
      open: async (p, o) =>
        job((await rpc<JobInfo>("terminal.open", p, o)).id, true),
    },
    jobs: {
      get: async (id) =>
        job(
          id,
          (await rpc<JobInfo & { terminal: boolean }>("job.get", { id }))
            .terminal,
        ),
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
        const id = await rpc("fs.watch.subscribe", { ref, recursive });
        try {
          while (!signal?.aborted) {
            const e = await rpc("fs.watch.next", { id });
            if (e) yield e;
            else await sleep(200);
          }
        } finally {
          await rpc("subscription.close", { id });
        }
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
