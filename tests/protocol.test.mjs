import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as currentSdk from "../packages/web-sdk/dist/index.js";

const { version: runtimeVersion } = JSON.parse(
  readFileSync("packages/web-sdk/package.json"),
);
const contract = JSON.parse(
  readFileSync("contracts/request.schema.json"),
).properties;
function withMockWindow(href, handler, run) {
  const url = new URL(href);
  const listeners = new Set();
  const prev = {
    window: globalThis.window,
    self: globalThis.self,
    top: globalThis.top,
    location: globalThis.location,
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
  };
  const mockWin = {
    postMessage(data, targetOrigin) {
      queueMicrotask(() => {
        if (!handler) return;
        const reply = handler(data, targetOrigin, dispatch);
        if (reply) dispatch(reply);
      });
    },
  };
  function dispatch(data) {
    const event = {
      source: mockWin,
      origin: url.protocol === "file:" ? "null" : url.origin,
      data,
    };
    for (const fn of Array.from(listeners)) fn(event);
  }
  const add = (type, fn) => {
    if (type === "message") listeners.add(fn);
  };
  const remove = (type, fn) => {
    if (type === "message") listeners.delete(fn);
  };
  globalThis.window = mockWin;
  globalThis.self = mockWin;
  globalThis.top = mockWin;
  globalThis.location = {
    href: url.href,
    protocol: url.protocol,
    origin: url.protocol === "file:" ? "null" : url.origin,
    pathname: url.pathname,
  };
  globalThis.addEventListener = add;
  globalThis.removeEventListener = remove;
  return Promise.resolve()
    .then(() => run(dispatch))
    .finally(() => {
      listeners.clear();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    });
}

test("probe() is side-effect-free in SSR, missing-extension, host-offline, tampered, and healthy states", async () => {
  const ssr = await currentSdk.probe();
  assert.deepEqual(ssr, {
    available: false,
    extensionInstalled: false,
    hostConnected: false,
    reason: "UNSUPPORTED_CONTEXT",
  });

  // Missing extension times out quickly without throwing
  await withMockWindow("https://app.example/", null, async () => {
    const res = await currentSdk.probe({ timeoutMs: 40 });
    assert.deepEqual(res, {
      available: false,
      extensionInstalled: false,
      hostConnected: false,
      reason: "EXTENSION_NOT_INSTALLED",
    });
  });

  // Extension present, native host offline
  await withMockWindow(
    "https://app.example/",
    (msg) => {
      if (msg.op === "session.probe") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: {
            available: false,
            extensionInstalled: true,
            hostConnected: false,
            reason: "HOST_MISSING",
          },
        };
      }
    },
    async () => {
      const res = await currentSdk.probe();
      assert.equal(res.available, false);
      assert.equal(res.extensionInstalled, true);
      assert.equal(res.hostConnected, false);
      assert.equal(res.reason, "HOST_MISSING");
    },
  );

  // Tampered signed local HTML
  await withMockWindow(
    "file:///home/dev/agent.html",
    (msg) => {
      if (msg.op === "session.probe") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: {
            available: false,
            extensionInstalled: true,
            hostConnected: true,
            reason: "SIGNATURE_INVALID",
            identity: {
              mode: "invalid_signature",
              reason: "SIGNATURE_MISMATCH",
            },
          },
        };
      }
    },
    async () => {
      const res = await currentSdk.probe();
      assert.equal(res.available, false);
      assert.equal(res.extensionInstalled, true);
      assert.equal(res.hostConnected, true);
      assert.equal(res.reason, "SIGNATURE_INVALID");
      assert.equal(res.identity?.mode, "invalid_signature");
    },
  );

  // Healthy signed local HTML
  await withMockWindow(
    "file:///C:/Tools/agent.html",
    (msg) => {
      if (msg.op === "session.probe") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: {
            available: true,
            extensionInstalled: true,
            hostConnected: true,
            protocolVersion: contract.v.const,
            runtimeVersion,
            platform: "windows",
            mode: "full",
            identity: {
              mode: "signed",
              appId: "dev.websharp.agent",
              fingerprint: "0123456789abcdef",
              hasExternalScripts: false,
            },
            capabilities: ["session.probe"],
          },
        };
      }
    },
    async () => {
      const res = await currentSdk.probe();
      assert.equal(res.available, true);
      assert.equal(res.mode, "full");
      assert.equal(res.protocolVersion, contract.v.const);
      assert.equal(res.identity?.mode, "signed");
      assert.ok(res.capabilities?.includes("session.probe"));
    },
  );
});

test("a session requires negotiated capabilities and never borrows the operation vocabulary", async () => {
  for (const value of [
    null,
    {},
    { capabilities: ["fs.open", 7] },
    { capabilities: [] },
  ]) {
    const calls = [];
    await withMockWindow(
      "https://capabilities.example/",
      (m) => {
        if (m.bridge !== "websharp.request") return;
        calls.push(m.op);
        return {
          bridge: "websharp.response",
          id: m.id,
          ok: true,
          result: m.op === "session.open" ? "sid" : value,
        };
      },
      async () => {
        if (value?.capabilities?.length === 0) {
          const s = await currentSdk.connect();
          assert.equal(s.has("fs.open"), false);
          assert.deepEqual(s.initial.capabilities, []);
          await s.disconnect();
        } else
          await assert.rejects(currentSdk.connect(), {
            code: "VERSION_MISMATCH",
          });
        assert.equal(calls.filter((op) => op === "session.info").length, 1);
      },
    );
  }
});

test("SDK conveniences select a single, unambiguous execution operation", async () => {
  const calls = [];
  const methods = [
    "process.spawn",
    "process.shell",
    "terminal.open",
    "service.launch",
  ];
  await withMockWindow(
    "https://editor.example/",
    (m) => {
      if (m.bridge !== "websharp.request") return;
      const result =
        m.op === "session.open"
          ? "sid"
          : m.op === "session.info"
            ? { capabilities: methods }
            : { id: "job" };
      if (!m.op.startsWith("session.")) calls.push(m);
      return { bridge: "websharp.response", id: m.id, ok: true, result };
    },
    async () => {
      const rt = await currentSdk.connect();
      await rt.proc.start({ executable: "app" });
      await rt.proc.start({ shell: "sh", command: "echo ok", io: "pipes" });
      await rt.proc.start({ shell: "sh", io: "pty", cols: 80, rows: 24 });
      await rt.proc.start({
        executable: "server",
        io: "framed",
        lifetime: "persistent",
      });
      await assert.rejects(rt.proc.start({ io: "unknown" }), {
        code: "INVALID_ARGUMENT",
      });
      assert.deepEqual(
        calls.map((m) => m.op),
        methods,
      );
      assert.deepEqual(calls[3].params, {
        protocol: "stdio-framed-v1",
        process: { executable: "server", lifetime: "persistent" },
      });
      for (const m of calls) assert.equal(m.params.io, undefined);
      await rt.disconnect();
    },
  );
});

test("session.has() and session.on() lifecycle events work end-to-end", async () => {
  await withMockWindow(
    "file:///Users/dev/studio.html",
    (msg) => {
      if (msg.bridge !== "websharp.request") return;
      if (msg.op === "session.open") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: "sid-1",
        };
      }
      if (msg.op === "session.info") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: {
            origin: "file:///Users/dev/studio.html",
            mode: "basic",
            protocolVersion: contract.v.const,
            runtimeVersion,
            platform: "macos",
            identity: { mode: "unsigned", sha256: "a".repeat(64) },
            capabilities: ["session.info", "session.close", "fs.stat"],
          },
        };
      }
      if (msg.op === "session.close") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: null,
        };
      }
    },
    async (dispatch) => {
      const rt = await currentSdk.connect();
      assert.equal(rt.has("fs.stat"), true);
      assert.equal(rt.has("fs.remove"), false);
      assert.equal(rt.has("future.unknown.op"), false);

      const events = [];
      rt.on("state", (e) => events.push(["state", e.refresh]));
      rt.on("revoked", (e) => events.push(["revoked", e.refresh]));
      rt.on("close", (e) => events.push(["close", e.reason]));

      dispatch({ bridge: "websharp.state", refresh: true });
      assert.deepEqual(events, [
        ["state", true],
        ["revoked", true],
        ["close", "REVOKED"],
      ]);
    },
  );
});

test("cross-platform file:/// URL validation accepts Windows + POSIX HTML and rejects unsafe paths", async () => {
  for (const bad of [
    "http://example.com/index.html",
    "file:///C:/Users/dev/notes.txt",
    "file:///home/dev/notes.txt",
    "file://server/share/agent.html",
  ]) {
    await withMockWindow(bad, null, async () => {
      const res = await currentSdk.probe({ timeoutMs: 20 });
      assert.equal(res.reason, "UNSUPPORTED_CONTEXT", `Should reject ${bad}`);
      await assert.rejects(
        currentSdk.connect({ timeoutMs: 20 }),
        (e) => e.code === "NOT_CONNECTED",
      );
    });
  }

  for (const good of [
    "file:///C:/Users/dev/agent.html",
    "file:///home/dev/agent.html",
    "file:///Users/dev/agent.htm",
  ]) {
    await withMockWindow(good, null, async () => {
      const res = await currentSdk.probe({ timeoutMs: 20 });
      assert.equal(
        res.reason,
        "EXTENSION_NOT_INSTALLED",
        `Should accept local HTML URL ${good}`,
      );
    });
  }
});

test("unified PathRef child(), 4-step random-access fs.open/readAt/writeAt/close, and unified proc.start", async () => {
  const mem = new Map();
  let nextHandle = 1;
  const procs = new Map();

  await withMockWindow(
    "https://phase2-app.example/",
    (msg) => {
      if (msg.bridge !== "websharp.request") return;
      const ok = (result) => ({
        bridge: "websharp.response",
        id: msg.id,
        ok: true,
        result,
      });
      if (msg.op === "session.open") return ok("sid-p2");
      if (msg.op === "session.info") {
        return ok({
          origin: "https://phase2-app.example",
          mode: "basic",
          protocolVersion: contract.v.const,
          runtimeVersion,
          platform: "linux",
          identity: { mode: "https" },
          capabilities: [
            "session.probe",
            "session.mux.open",
            "fs.open",
            "fs.readAt",
            "fs.writeAt",
            "fs.close",
            "service.launch",
          ],
        });
      }
      if (msg.op === "fs.open") {
        assert.equal(msg.params.ref.root, "app");
        assert.equal(msg.params.ref.path, "db/state.sqlite");
        const hid = `h-${nextHandle++}`;
        mem.set(hid, Buffer.alloc(0));
        return ok({ handleId: hid, size: "0" });
      }
      if (msg.op === "fs.writeAt") {
        const cur = mem.get(msg.params.handleId);
        const off = Number(msg.params.offset);
        const chunk = Buffer.from(msg.params.data, "base64");
        const needed = Math.max(cur.length, off + chunk.length);
        const next = Buffer.alloc(needed);
        cur.copy(next);
        chunk.copy(next, off);
        const finalBuf =
          msg.params.truncate !== undefined
            ? next.subarray(0, Number(msg.params.truncate))
            : next;
        mem.set(msg.params.handleId, Buffer.from(finalBuf));
        return ok({
          bytesWritten: chunk.length,
          size: String(finalBuf.length),
        });
      }
      if (msg.op === "fs.readAt") {
        const cur = mem.get(msg.params.handleId);
        const off = Number(msg.params.offset);
        const len = Number(msg.params.length);
        const slice = cur.subarray(off, off + len);
        return ok({
          data: slice.toString("base64"),
          bytesRead: slice.length,
          eof: off + slice.length >= cur.length,
        });
      }
      if (msg.op === "fs.close") {
        mem.delete(msg.params.handleId);
        return ok(null);
      }
      if (msg.op === "service.launch") {
        assert.equal(msg.params.protocol, "stdio-framed-v1");
        const skey = msg.params.process.singletonKey;
        if (skey && procs.has(skey)) {
          return ok({ ...procs.get(skey), reused: true });
        }
        const info = {
          id: "proc-1",
          state: "running",
          lifetime: msg.params.lifetime ?? "session",
          io: "framed",
          singletonKey: skey,
          outputTruncated: false,
        };
        if (skey) procs.set(skey, info);
        return ok(info);
      }
      if (msg.op === "job.get") {
        return ok({
          id: msg.params.id,
          state: "running",
          lifetime: "persistent",
          io: "framed",
          outputTruncated: false,
        });
      }
      if (msg.op === "job.forget" || msg.op === "session.close")
        return ok(null);
    },
    async () => {
      const rt = await currentSdk.connect();
      assert.equal(rt.has("session.mux.open"), true);
      assert.equal(rt.has("fs.open"), true);
      assert.equal(rt.has("service.launch"), true);

      assert.deepEqual(
        rt.fs.child({ root: "selection:sel-9", path: "" }, "src/main.ts"),
        { root: "selection:sel-9", path: "src/main.ts" },
      );
      assert.deepEqual(
        rt.fs.child({ root: "app", path: "db" }, "state.sqlite"),
        {
          root: "app",
          path: "db/state.sqlite",
        },
      );
      assert.deepEqual(
        rt.fs.child({ root: "host", path: "C:\\proj" }, "sub/a.txt"),
        {
          root: "host",
          path: "C:\\proj\\sub\\a.txt",
        },
      );

      // 4-step random-access file handle with >128 KiB transparent chunking + truncate
      const handle = await rt.fs.open(
        { root: "app", path: "db/state.sqlite" },
        { mode: "readwrite" },
      );
      const big = new Uint8Array(200_000);
      for (let i = 0; i < big.length; i++) big[i] = i & 0xff;
      const w = await handle.writeAt(0, big, { sync: true });
      assert.equal(w.bytesWritten, 200_000);
      assert.equal(w.size, "200000");

      const r = await handle.readAt(0, 200_000);
      assert.equal(r.eof, true);
      assert.equal(r.bytes.byteLength, 200_000);
      assert.deepEqual(r.bytes, big);

      const wt = await handle.writeAt(0, new Uint8Array(0), { truncate: 16 });
      assert.equal(wt.size, "16");
      await handle.close();

      // Unified proc.start with PathRef cwd + singletonKey reuse
      const p1 = await rt.proc.start({
        executable: "node",
        args: ["worker.js"],
        cwd: { root: "app", path: "" },
        io: "framed",
        lifetime: "persistent",
        singletonKey: "engine-v1",
      });
      const p2 = await rt.proc.start({
        executable: "node",
        args: ["worker.js"],
        cwd: { root: "app", path: "" },
        io: "framed",
        lifetime: "persistent",
        singletonKey: "engine-v1",
      });
      assert.equal(p1.id, p2.id);
      assert.equal((await p1.info()).io, "framed");
      await p1.forget();
      await rt.disconnect();
    },
  );
});

test("PB2 single-connection multiplexing runs concurrent reads & streaming network.fetch over 1 WebSocket", async () => {
  const PB2_MAGIC = 0x324250;
  const encodePb2 = (
    kind,
    streamId,
    payload = new Uint8Array(0),
    flags = 0,
    credit = 0n,
  ) => {
    const buf = new Uint8Array(24 + payload.byteLength);
    const v = new DataView(buf.buffer);
    v.setUint32(0, PB2_MAGIC, true);
    buf[4] = kind;
    buf[5] = flags;
    v.setUint32(8, streamId, true);
    v.setUint32(12, payload.byteLength, true);
    v.setBigUint64(16, credit, true);
    buf.set(payload, 24);
    return buf;
  };
  const decodePb2 = (raw) => {
    const buf = new Uint8Array(raw);
    const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    return {
      kind: buf[4],
      flags: buf[5],
      streamId: v.getUint32(8, true),
      credit: v.getBigUint64(16, true),
      payload: buf.subarray(24),
    };
  };

  let wsCount = 0;
  const seenOpenParams = [];
  const prevWS = globalThis.WebSocket;

  class MockMuxWebSocket {
    static OPEN = 1;
    readyState = 0;
    binaryType = "arraybuffer";
    constructor(url) {
      wsCount++;
      assert.match(url, /^ws:\/\/127\.0\.0\.1:45678\/mux$/);
      this.handshook = false;
      this.netStreams = new Map();
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(data) {
      if (!this.handshook) {
        const hs = JSON.parse(data);
        assert.equal(hs.ticket, "mux-ticket-1");
        this.handshook = true;
        queueMicrotask(() =>
          this.onmessage?.({
            data: encodePb2(2, 0, new Uint8Array(0), 0, 2097152n).buffer,
          }),
        );
        return;
      }
      const f = decodePb2(data);
      if (f.kind === 1) {
        // OPEN
        const { ticket } = JSON.parse(new TextDecoder().decode(f.payload));
        queueMicrotask(() => {
          this.onmessage?.({
            data: encodePb2(2, f.streamId, new Uint8Array(0), 0, 2097152n)
              .buffer,
          });
          if (ticket.startsWith("read-")) {
            // Single-RTT DATA | FIN!
            const body = new TextEncoder().encode(`content:${ticket}`);
            this.onmessage?.({
              data: encodePb2(3, f.streamId, body, 0x01).buffer,
            });
          } else if (ticket === "net-put-1") {
            this.netStreams.set(f.streamId, { meta: null, chunks: [] });
          }
        });
      } else if (f.kind === 3 && this.netStreams.has(f.streamId)) {
        const st = this.netStreams.get(f.streamId);
        if (!st.meta) {
          st.meta = JSON.parse(new TextDecoder().decode(f.payload));
        } else {
          st.chunks.push(Buffer.from(f.payload));
        }
        if ((f.flags & 0x01) !== 0) {
          const uploaded = Buffer.concat(st.chunks).toString("utf8");
          const head = new TextEncoder().encode(
            JSON.stringify({
              status: 200,
              contentType: "application/json",
              headers: { "x-echo-key": st.meta.headers["X-Api-Key"] },
            }),
          );
          const body = new TextEncoder().encode(
            JSON.stringify({ echoed: uploaded }),
          );
          queueMicrotask(() => {
            this.onmessage?.({
              data: encodePb2(3, f.streamId, head, 0).buffer,
            });
            this.onmessage?.({
              data: encodePb2(3, f.streamId, body, 0x01).buffer,
            });
          });
        }
      }
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  globalThis.WebSocket = MockMuxWebSocket;
  try {
    await withMockWindow(
      "https://mux.example/",
      (msg) => {
        if (msg.bridge !== "websharp.request") return;
        const ok = (result) => ({
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result,
        });
        if (msg.op === "session.open") return ok("sid-mux");
        if (msg.op === "session.info") {
          return ok({
            origin: "https://mux.example",
            mode: "basic",
            capabilities: ["session.mux.open"],
          });
        }
        if (msg.op === "session.mux.open") {
          return ok({
            url: "ws://127.0.0.1:45678/mux",
            ticket: "mux-ticket-1",
            sessionId: "sid-mux",
            protocol: "pb2",
          });
        }
        if (msg.op === "fs.read.open") {
          return ok({
            url: "ws://127.0.0.1:45678",
            ticket: `read-${msg.params.ref.path}`,
            sessionId: "sid-mux",
          });
        }
        if (msg.op === "network.open") {
          seenOpenParams.push(msg.params);
          return ok({
            url: "ws://127.0.0.1:45678",
            ticket: "net-put-1",
            sessionId: "sid-mux",
          });
        }
        if (msg.op === "session.close") return ok(null);
      },
      async () => {
        const rt = await currentSdk.connect();
        // Run 2 concurrent file reads + 1 streaming PUT request over 1 single mux WebSocket!
        const [s1, s2, resp] = await Promise.all([
          rt.fs.read({ root: "app", path: "a.txt" }),
          rt.fs.read({ root: "cache", path: "b.txt" }),
          rt.network.fetch("https://api.example/v1/upload?v=2", {
            method: "PUT",
            headers: { "X-Api-Key": "secret-in-data-plane" },
            bearer: "tok-123",
            body: new TextEncoder().encode("streamed-put-payload"),
            redirect: "same-origin",
            proxy: "system",
          }),
        ]);
        const readAll = async (stream) =>
          new TextDecoder().decode(
            Buffer.concat(await Array.fromAsync(stream, (c) => Buffer.from(c))),
          );
        assert.equal(await readAll(s1), "content:read-a.txt");
        assert.equal(await readAll(s2), "content:read-b.txt");
        assert.equal(resp.status, 200);
        assert.equal(resp.headers.get("x-echo-key"), "secret-in-data-plane");
        assert.deepEqual(await resp.json(), { echoed: "streamed-put-payload" });

        // Exactly ONE persistent multiplexed WebSocket was opened for all 3 streams!
        assert.equal(wsCount, 1);
        // Control plane NEVER saw headers, bearer, or body!
        assert.deepEqual(seenOpenParams, [
          {
            url: "https://api.example/v1/upload?v=2",
            method: "PUT",
            redirect: "same-origin",
            proxy: "system",
          },
        ]);
        await rt.disconnect();
      },
    );
  } finally {
    if (prevWS === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = prevWS;
  }
});

test("default localAccess, workspace storage request, sensitive global access request, artifact store, and PathRef executable", async () => {
  const digest = "a".repeat(64);
  const store = new Map();
  let seenExecutable = null;
  let currentAccess = "sandbox";
  let storageGranted = false;

  await withMockWindow(
    "https://phase3-app.example/",
    (msg) => {
      if (msg.bridge !== "websharp.request") return;
      const ok = (result) => ({
        bridge: "websharp.response",
        id: msg.id,
        ok: true,
        result,
      });
      const caps = [
        "session.probe",
        "session.mux.open",
        "access.global.request",
        "fs.storage.request",
        "fs.select",
        "process.spawn",
        "artifact.ensure",
        "artifact.remove",
        "artifact.list",
      ];
      if (msg.op === "session.probe") {
        return ok({
          available: true,
          extensionInstalled: true,
          hostConnected: true,
          protocolVersion: contract.v.const,
          runtimeVersion,
          platform: "windows",
          mode: "basic",
          localAccess: currentAccess,
          identity: { mode: "https" },
          capabilities: caps,
        });
      }
      if (msg.op === "session.open") return ok("sid-p3");
      if (msg.op === "session.info") {
        return ok({
          origin: "https://phase3-app.example",
          mode: "basic",
          localAccess: currentAccess,
          storageGranted,
          protocolVersion: contract.v.const,
          runtimeVersion,
          platform: "windows",
          identity: { mode: "https" },
          capabilities: caps,
        });
      }
      if (msg.op === "fs.storage.request") {
        storageGranted = true;
        return ok({
          ref: { root: "app", path: "" },
          cacheRef: { root: "cache", path: "" },
          displayPath: "/apps/phase3/data",
        });
      }
      if (msg.op === "fs.select") {
        if (currentAccess === "none") currentAccess = "sandbox";
        return ok({
          ref: { root: "selection:sel-1", path: "" },
          displayPath: "/workspace/project",
          localAccess: currentAccess,
        });
      }
      if (msg.op === "access.global.request") {
        currentAccess = "global";
        return ok({
          localAccess: "global",
          capabilities: caps,
        });
      }
      if (msg.op === "artifact.ensure") {
        assert.equal(msg.params.url, "https://cdn.example/tool.zip");
        assert.equal(msg.params.sha256, digest);
        assert.equal(msg.params.format, "zip");
        const cached = store.has(digest);
        const info = {
          ref: { root: `artifact:${digest}`, path: "" },
          sha256: digest,
          format: "zip",
          bytes: "2048",
          cached,
        };
        store.set(digest, { ...info, cached: true });
        return ok(info);
      }
      if (msg.op === "artifact.list") {
        return ok(Array.from(store.values()));
      }
      if (msg.op === "artifact.remove") {
        assert.equal(msg.params.sha256, digest);
        store.delete(digest);
        return ok(null);
      }
      if (msg.op === "process.spawn") {
        seenExecutable = msg.params.executable;
        return ok({
          id: "proc-sandbox-1",
          state: "running",
          lifetime: "session",
          io: "pipes",
          localAccess: currentAccess,
          outputTruncated: false,
        });
      }
      if (msg.op === "job.get") {
        return ok({
          id: msg.params.id,
          state: "running",
          lifetime: "session",
          io: "pipes",
          localAccess: currentAccess,
          outputTruncated: false,
        });
      }
      if (msg.op === "session.close") return ok(null);
    },
    async () => {
      const probed = await currentSdk.probe();
      assert.equal(probed.available, true);
      assert.equal(probed.localAccess, "sandbox");

      const rt = await currentSdk.connect();
      const info = await rt.info();
      assert.equal(info.localAccess, "sandbox");
      assert.equal(info.storageGranted, false);
      assert.equal(rt.has("artifact.ensure"), true);
      assert.equal(rt.has("artifact.remove"), true);
      assert.equal(rt.has("artifact.list"), true);
      assert.equal(rt.has("fs.storage.request"), true);
      assert.equal(rt.has("access.global.request"), true);
      assert.equal(rt.has("grant.localAccess"), false);
      assert.equal(rt.has("grant.sandbox"), false);

      const storage = await rt.fs.requestStorage();
      assert.deepEqual(storage, {
        ref: { root: "app", path: "" },
        cacheRef: { root: "cache", path: "" },
        displayPath: "/apps/phase3/data",
      });
      assert.equal((await rt.info()).storageGranted, true);

      const picked = await rt.fs.select({
        kind: "directory",
        access: "readwrite",
      });
      assert.equal(picked.localAccess, "sandbox");
      assert.deepEqual(picked.ref, { root: "selection:sel-1", path: "" });

      const first = await rt.artifact.ensure({
        url: new URL("https://cdn.example/tool.zip"),
        sha256: digest,
        format: "zip",
      });
      assert.equal(first.cached, false);
      assert.deepEqual(first.ref, {
        root: `artifact:${digest}`,
        path: "",
      });

      const second = await rt.artifact.ensure({
        url: "https://cdn.example/tool.zip",
        sha256: digest,
        format: "zip",
      });
      assert.equal(second.cached, true);

      const binRef = rt.fs.child(first.ref, "bin/tool.exe");
      assert.deepEqual(binRef, {
        root: `artifact:${digest}`,
        path: "bin/tool.exe",
      });

      const proc = await rt.proc.start({
        executable: binRef,
        args: ["--version"],
      });
      assert.deepEqual(seenExecutable, binRef);
      assert.equal((await proc.info()).localAccess, "sandbox");

      const globalRes = await rt.access.requestGlobal();
      assert.equal(globalRes.localAccess, "global");
      assert.ok(globalRes.capabilities.includes("access.global.request"));
      assert.equal((await rt.info()).localAccess, "global");

      const listed = await rt.artifact.list();
      assert.equal(listed.length, 1);
      assert.equal(listed[0].sha256, digest);

      await rt.artifact.remove(digest);
      assert.deepEqual(await rt.artifact.list(), []);

      await rt.disconnect();
    },
  );
});

test("5-browser extension matrix builds Chromium, Firefox Desktop+Android (.xpi), Safari, and deterministic IDs", () => {
  const chromium = JSON.parse(
    readFileSync("dist/extension/manifest.json", "utf8"),
  );
  assert.equal(chromium.manifest_version, 3);
  assert.equal(chromium.background.service_worker, "worker.js");
  assert.doesNotMatch(chromium.description, /\bWindows\b/);

  const firefox = JSON.parse(
    readFileSync("dist/firefox/manifest.json", "utf8"),
  );
  assert.equal(
    firefox.browser_specific_settings.gecko.id,
    "websharp@vexpaer.com",
  );
  assert.equal(
    firefox.browser_specific_settings.gecko_android.strict_min_version,
    "140.0",
  );
  const xpi = readFileSync("dist/websharp-firefox.xpi");
  assert.equal(xpi[0], 0x50); // 'P'
  assert.equal(xpi[1], 0x4b); // 'K'
  assert.ok(xpi.byteLength > 1000);

  const safari = JSON.parse(readFileSync("dist/safari/manifest.json", "utf8"));
  assert.equal(safari.manifest_version, 3);
  assert.equal(safari.background.service_worker, "worker.js");
  assert.equal(safari.options_ui.page, "dashboard.html");
  assert.ok(readFileSync("dist/safari/worker.js", "utf8").length > 0);
  assert.ok(readFileSync("dist/safari/bridge.js", "utf8").length > 0);

  const ids = JSON.parse(readFileSync("dist/extension-ids.json", "utf8"));
  for (const browser of ["chrome", "edge", "opera"]) {
    assert.match(ids[browser].extensionId, /^[a-p]{32}$/);
    assert.equal(
      ids[browser].origin,
      `chrome-extension://${ids[browser].extensionId}/`,
    );
  }
  assert.equal(ids.firefox.addonId, "websharp@vexpaer.com");
  assert.equal(ids.safari.bundleId, "dev.websharp.runtime.SafariExtension");
});

test("Mobile Companion WebSocket bridge runs @websharp/sdk with zero app changes on extensionless mobile browsers", async () => {
  const prevWS = globalThis.WebSocket;
  let seenAuth = null;
  let closedCount = 0;

  class MockCompanionWebSocket {
    static OPEN = 1;
    readyState = 0;
    constructor(url) {
      assert.equal(url, "ws://127.0.0.1:45679/companion");
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.type === "companion.auth") {
        seenAuth = msg;
        return;
      }
      const reply = (result) =>
        queueMicrotask(() =>
          this.onmessage?.({
            data: JSON.stringify({
              bridge: "websharp.response",
              id: msg.id,
              ok: true,
              result,
            }),
          }),
        );
      const mobileCaps = [
        "session.probe",
        "session.open",
        "session.info",
        "session.close",
        "fs.open",
        "fs.readAt",
        "fs.writeAt",
        "fs.close",
        "artifact.ensure",
      ];
      if (msg.op === "session.probe") {
        return reply({
          available: true,
          extensionInstalled: false,
          hostConnected: true,
          protocolVersion: contract.v.const,
          runtimeVersion,
          platform: "android",
          mode: "basic",
          localAccess: "sandbox",
          identity: { mode: "https" },
          capabilities: mobileCaps,
        });
      }
      if (msg.op === "session.open") return reply("sid-android-1");
      if (msg.op === "session.info") {
        return reply({
          origin: "https://mobile-app.example",
          mode: "basic",
          localAccess: "sandbox",
          protocolVersion: contract.v.const,
          runtimeVersion,
          platform: "android",
          identity: { mode: "https" },
          capabilities: mobileCaps,
        });
      }
      if (msg.op === "session.close") return reply(null);
    }
    close() {
      if (this.readyState !== 3) {
        this.readyState = 3;
        closedCount++;
        this.onclose?.();
      }
    }
  }

  globalThis.WebSocket = MockCompanionWebSocket;
  try {
    await withMockWindow("https://mobile-app.example/", null, async () => {
      // Non-loopback plaintext ws:// companion URLs MUST be rejected
      const badProbe = await currentSdk.probe({
        companion: { url: "ws://evil.example/companion", token: "tok" },
      });
      assert.equal(badProbe.available, false);
      assert.equal(badProbe.reason, "INVALID_ARGUMENT");

      const companion = {
        url: "ws://127.0.0.1:45679/companion",
        token: "paired-mobile-token-123",
      };
      const probed = await currentSdk.probe({ companion });
      assert.equal(probed.available, true);
      assert.equal(probed.platform, "android");
      assert.equal(probed.localAccess, "sandbox");
      assert.deepEqual(seenAuth, {
        type: "companion.auth",
        token: "paired-mobile-token-123",
        origin: "https://mobile-app.example",
      });

      const rt = await currentSdk.connect({ companion });
      const info = await rt.info();
      assert.equal(info.platform, "android");
      assert.equal(info.localAccess, "sandbox");
      assert.equal(rt.has("fs.open"), true);
      assert.equal(rt.has("artifact.ensure"), true);
      assert.equal(rt.has("terminal.open"), false);
      await rt.disconnect();
      assert.ok(closedCount >= 2);
    });
  } finally {
    if (prevWS === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = prevWS;
  }
});

function extensionWorker(vm, configure = () => {}) {
  const listeners = { onMessage: [], onUpdated: [] };
  const badges = new Map();
  const EXT_ID = "conformance-ext-id";
  const sandbox = {
    console,
    URL,
    TextEncoder,
    TextDecoder,
    AbortController,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    chrome: {
      runtime: {
        id: EXT_ID,
        getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
        sendMessage: () => Promise.resolve(),
        connectNative: () => {
          throw Error("HOST_MISSING");
        },
        onStartup: { addListener() {} },
        onInstalled: { addListener() {} },
        onConnect: { addListener() {} },
        onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      },
      storage: {
        local: {
          get: async () => ({ profile: "p1", token: "t1" }),
          set: async () => {},
          setAccessLevel: async () => {},
        },
      },
      tabs: {
        onActivated: { addListener() {} },
        onRemoved: { addListener() {} },
        onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
        get: async () => ({ active: true, windowId: 1 }),
      },
      action: {
        setIcon: async () => {},
        setTitle: async () => {},
        setPopup: async () => {},
        setBadgeText: async ({ tabId, text }) => badges.set(tabId, text),
        setBadgeBackgroundColor: async () => {},
      },
    },
  };
  configure(sandbox.chrome.runtime);
  vm.runInNewContext(readFileSync("dist/extension/worker.js", "utf8"), sandbox);
  const dispatch = (msg, sender) =>
    new Promise((resolve) => {
      for (const fn of listeners.onMessage) fn(msg, sender, resolve);
    });
  const popupSender = {
    id: EXT_ID,
    url: `chrome-extension://${EXT_ID}/popup.html`,
  };
  return { dispatch, popupSender, EXT_ID, listeners, badges };
}

test("bundled worker pairs native ports without depending on the control handshake", async () => {
  const messages = [];
  let control;
  const { dispatch, popupSender } = extensionWorker(await import("node:vm"), (runtime) => {
    runtime.getPlatformInfo = async () => ({os:"win"});
    runtime.getManifest = () => ({version:runtimeVersion});
    runtime.connectNative = () => {
      let receive, close;
      return {
        onMessage: {addListener: f => { receive = f; }},
        onDisconnect: {addListener: f => { close = f; }},
        disconnect: () => close(),
        postMessage(q) {
          messages.push(q);
          if (q.op === "manager.watch") {
            control = receive;
            return; // control port has not acknowledged the handshake
          }
          queueMicrotask(() => receive({id:q.id,ok:true,result:q.op === "hello"
            ? {protocol:q.v} : {version:runtimeVersion}}));
        }
      };
    };
  });
  const getStatus = () => dispatch({op:"admin.status"},popupSender);
  assert.equal((await getStatus()).result.version, runtimeVersion);
  const hello = messages.find(m => m.op === "hello");
  const watch = messages.find(m => m.op === "manager.watch");
  assert.equal(hello.extensionVersion,runtimeVersion);
  assert.equal(watch.version,hello.extensionVersion);
  assert.match(hello.instance,/^[0-9a-f-]{36}$/);
  assert.equal(watch.instance,hello.instance);
  assert.equal(watch.token,undefined);
  assert.equal(watch.profile,undefined);
  control({op:"manager.ready"});
  assert.equal((await getStatus()).ok,true);
  assert.equal(messages.filter(m => m.op === "manager.watch").length,1);
});

test("Extension 3-state presence detection: ordinary site stays idle, meta/sdk upgrades monotonically, navigation clears, non-UI callers isolated", async () => {
  const { dispatch, popupSender, EXT_ID, listeners, badges } = extensionWorker(await import("node:vm"));
  const tabSender = (tabId, url) => ({
    id: EXT_ID,
    frameId: 0,
    url,
    tab: { id: tabId, url, incognito: false },
  });

  const idle = await dispatch({ op: "tab.status", tabId: 7 }, popupSender);
  assert.equal(idle.result.detected, false);
  assert.equal(idle.result.signal, "none");

  await dispatch(
    { op: "tab.signal", signal: "meta" },
    tabSender(7, "https://app.example/"),
  );
  const meta = await dispatch({ op: "tab.status", tabId: 7 }, popupSender);
  assert.equal(meta.result.detected, true);
  assert.equal(meta.result.signal, "meta");
  assert.equal(badges.get(7), "•");

  await dispatch(
    { op: "tab.signal", signal: "sdk" },
    tabSender(7, "https://app.example/"),
  );
  assert.equal(
    (await dispatch({ op: "tab.status", tabId: 7 }, popupSender)).result.signal,
    "sdk",
  );
  await dispatch(
    { op: "tab.signal", signal: "meta" },
    tabSender(7, "https://app.example/"),
  );
  assert.equal(
    (await dispatch({ op: "tab.status", tabId: 7 }, popupSender)).result.signal,
    "sdk",
  );

  for (const fn of listeners.onUpdated) {
    fn(7, { status: "loading", url: "https://www.google.com/" });
  }
  const cleared = await dispatch({ op: "tab.status", tabId: 7 }, popupSender);
  assert.equal(cleared.result.detected, false);
  assert.equal(badges.get(7), "");
});
