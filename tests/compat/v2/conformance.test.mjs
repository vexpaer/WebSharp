import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as frozenSdk from "./sdk-v2.0.js";
import * as currentSdk from "../../../packages/web-sdk/dist/index.js";

const BASELINE_V2_OPS = [
  "session.open",
  "session.info",
  "session.close",
  "fs.select",
  "fs.stat",
  "fs.list",
  "fs.read.open",
  "fs.write.open",
  "fs.mkdir",
  "fs.move",
  "fs.remove",
  "fs.watch.subscribe",
  "process.spawn",
  "process.shell",
  "terminal.open",
  "terminal.resize",
  "job.list",
  "job.get",
  "job.wait",
  "job.output.open",
  "job.input.open",
  "job.closeStdin",
  "job.stop",
  "job.forget",
  "service.launch",
  "service.get",
  "service.list",
  "service.channel.open",
  "service.stop",
  "environment.inspect",
  "environment.resolve",
  "system.snapshot",
  "network.open",
];

/**
 * Lightweight deterministic browser `window` harness for testing SDK wire behavior
 * against both frozen v2.0 and current SDK builds without requiring a real browser.
 */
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

test("contract v2 remains frozen and additive-only", () => {
  const schema = JSON.parse(
    readFileSync("contracts/request.schema.json", "utf8"),
  );
  assert.equal(schema.properties.v.const, 2);
  const ops = new Map(
    schema.properties.op.oneOf.map((entry) => [entry.const, entry]),
  );
  for (const op of BASELINE_V2_OPS) {
    assert.ok(ops.has(op), `Baseline v2.0 op missing: ${op}`);
  }
  assert.equal(ops.get("session.probe")?.["x-permission"], "session");
  assert.equal(ops.get("session.mux.open")?.["x-permission"], "session");
  assert.equal(ops.get("fs.open")?.["x-permission"], "files");
  assert.equal(ops.get("fs.readAt")?.["x-permission"], "files");
  assert.equal(ops.get("fs.writeAt")?.["x-permission"], "files");
  assert.equal(ops.get("fs.close")?.["x-permission"], "files");
  assert.equal(ops.get("proc.start")?.["x-permission"], "programs");
  assert.equal(ops.get("artifact.ensure")?.["x-permission"], "network");
  assert.equal(ops.get("artifact.ensure")?.["x-remember"], true);
  assert.equal(ops.get("artifact.remove")?.["x-permission"], "files");
  assert.equal(ops.get("artifact.remove")?.["x-remember"], true);
  assert.equal(ops.get("artifact.list")?.["x-permission"], "files");
  assert.equal(ops.get("artifact.list")?.["x-remember"], true);
  assert.equal(
    ops.has("grant.sandbox"),
    false,
    "Admin-only grant.sandbox must never be exposed in public contract schema",
  );
});

test("frozen v2.0 SDK stays compatible with enriched Phase 1-3 runtime responses", async () => {
  assert.equal(typeof frozenSdk.connect, "function");
  assert.equal(typeof frozenSdk.autoConnect, "function");
  await assert.rejects(frozenSdk.connect(), (e) => e.code === "NOT_CONNECTED");

  await withMockWindow(
    "https://legacy-app.example/index.html",
    (msg) => {
      if (msg.bridge !== "websharp.request") return;
      assert.equal(msg.v, 2);
      if (msg.op === "session.open") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: "sid-v2-legacy",
        };
      }
      if (msg.op === "session.info") {
        return {
          bridge: "websharp.response",
          id: msg.id,
          ok: true,
          result: {
            origin: "https://legacy-app.example",
            mode: "basic",
            capabilities: [...BASELINE_V2_OPS, "session.probe"],
            // Additive Phase 1-3 fields must not break frozen v2.0 SDK
            protocolVersion: 2,
            runtimeVersion: "0.2.0",
            platform: "linux",
            sandboxMode: "sandbox",
            identity: { mode: "https" },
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
    async () => {
      const rt = await frozenSdk.connect();
      const info = await rt.info();
      assert.equal(info.origin, "https://legacy-app.example");
      assert.equal(info.mode, "basic");
      assert.ok(info.capabilities.includes("fs.stat"));
      await rt.disconnect();
    },
  );
});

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
            protocolVersion: 2,
            runtimeVersion: "0.2.0",
            platform: "windows",
            mode: "full",
            identity: {
              mode: "signed",
              appId: "dev.websharp.agent",
              fingerprint: "0123456789abcdef",
              hasRemoteScripts: false,
            },
            capabilities: [...BASELINE_V2_OPS, "session.probe"],
          },
        };
      }
    },
    async () => {
      const res = await currentSdk.probe();
      assert.equal(res.available, true);
      assert.equal(res.mode, "full");
      assert.equal(res.protocolVersion, 2);
      assert.equal(res.identity?.mode, "signed");
      assert.ok(res.capabilities?.includes("session.probe"));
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
            protocolVersion: 2,
            runtimeVersion: "0.2.0",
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

test("Phase 2: unified PathRef child(), 4-step random-access fs.open/readAt/writeAt/close, and unified proc.start", async () => {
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
          protocolVersion: 2,
          runtimeVersion: "0.2.0",
          platform: "linux",
          identity: { mode: "https" },
          capabilities: [
            ...BASELINE_V2_OPS,
            "session.probe",
            "session.mux.open",
            "fs.open",
            "fs.readAt",
            "fs.writeAt",
            "fs.close",
            "proc.start",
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
      if (msg.op === "proc.start") {
        const skey = msg.params.singletonKey;
        if (skey && procs.has(skey)) {
          return ok({ ...procs.get(skey), reused: true });
        }
        const info = {
          id: "proc-1",
          state: "running",
          lifetime: msg.params.lifetime ?? "session",
          io: msg.params.io ?? "pipes",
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
      assert.equal(rt.has("proc.start"), true);

      // Unified PathRef child() helper across selection, virtual roots, and legacy host paths
      assert.deepEqual(
        rt.fs.child({ path: "C:\\proj", selectionId: "sel-9" }, "src/main.ts"),
        { root: "selection:sel-9", path: "src/main.ts" },
      );
      assert.deepEqual(
        rt.fs.child({ root: "app", path: "db" }, "state.sqlite"),
        {
          root: "app",
          path: "db/state.sqlite",
        },
      );
      assert.deepEqual(rt.fs.child({ path: "C:\\proj" }, "sub/a.txt"), {
        path: "C:\\proj\\sub\\a.txt",
      });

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

test("Phase 2: PB2 single-connection multiplexing runs concurrent reads & streaming network.fetch over 1 WebSocket", async () => {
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
            capabilities: [...BASELINE_V2_OPS, "session.mux.open"],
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

test("Phase 3: default sandboxMode, content-addressed artifact store, and PathRef executable", async () => {
  const digest = "a".repeat(64);
  const store = new Map();
  let seenExecutable = null;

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
        ...BASELINE_V2_OPS,
        "session.probe",
        "session.mux.open",
        "proc.start",
        "artifact.ensure",
        "artifact.remove",
        "artifact.list",
      ];
      if (msg.op === "session.probe") {
        return ok({
          available: true,
          extensionInstalled: true,
          hostConnected: true,
          protocolVersion: 2,
          runtimeVersion: "0.2.0",
          platform: "windows",
          mode: "basic",
          sandboxMode: "sandbox",
          identity: { mode: "https" },
          capabilities: caps,
        });
      }
      if (msg.op === "session.open") return ok("sid-p3");
      if (msg.op === "session.info") {
        return ok({
          origin: "https://phase3-app.example",
          mode: "basic",
          sandboxMode: "sandbox",
          protocolVersion: 2,
          runtimeVersion: "0.2.0",
          platform: "windows",
          identity: { mode: "https" },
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
      if (msg.op === "proc.start") {
        seenExecutable = msg.params.executable;
        return ok({
          id: "proc-sandbox-1",
          state: "running",
          lifetime: "session",
          io: "pipes",
          sandboxMode: "sandbox",
          outputTruncated: false,
        });
      }
      if (msg.op === "job.get") {
        return ok({
          id: msg.params.id,
          state: "running",
          lifetime: "session",
          io: "pipes",
          sandboxMode: "sandbox",
          outputTruncated: false,
        });
      }
      if (msg.op === "session.close") return ok(null);
    },
    async () => {
      const probed = await currentSdk.probe();
      assert.equal(probed.available, true);
      assert.equal(probed.sandboxMode, "sandbox");

      const rt = await currentSdk.connect();
      const info = await rt.info();
      assert.equal(info.sandboxMode, "sandbox");
      assert.equal(rt.has("artifact.ensure"), true);
      assert.equal(rt.has("artifact.remove"), true);
      assert.equal(rt.has("artifact.list"), true);
      assert.equal(rt.has("grant.sandbox"), false);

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
      assert.equal((await proc.info()).sandboxMode, "sandbox");

      const listed = await rt.artifact.list();
      assert.equal(listed.length, 1);
      assert.equal(listed[0].sha256, digest);

      await rt.artifact.remove(digest);
      assert.deepEqual(await rt.artifact.list(), []);

      await rt.disconnect();
    },
  );
});

test("Phase 4: 5-browser extension matrix builds Chromium, Firefox Desktop+Android (.xpi), Safari, and deterministic IDs", () => {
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

test("Phase 4: Mobile Companion WebSocket bridge runs @websharp/sdk with zero app changes on extensionless mobile browsers", async () => {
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
        "network.open",
      ];
      if (msg.op === "session.probe") {
        return reply({
          available: true,
          extensionInstalled: false,
          hostConnected: true,
          protocolVersion: 2,
          runtimeVersion: "0.2.0",
          platform: "android",
          mode: "basic",
          sandboxMode: "sandbox",
          relayConnected: false,
          identity: { mode: "https" },
          capabilities: mobileCaps,
        });
      }
      if (msg.op === "session.open") return reply("sid-android-1");
      if (msg.op === "session.info") {
        return reply({
          origin: "https://mobile-app.example",
          mode: "basic",
          sandboxMode: "sandbox",
          relayConnected: false,
          protocolVersion: 2,
          runtimeVersion: "0.2.0",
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
      assert.equal(probed.sandboxMode, "sandbox");
      assert.equal(probed.relayConnected, false);
      assert.deepEqual(seenAuth, {
        type: "companion.auth",
        token: "paired-mobile-token-123",
        origin: "https://mobile-app.example",
      });

      const rt = await currentSdk.connect({ companion });
      const info = await rt.info();
      assert.equal(info.platform, "android");
      assert.equal(info.sandboxMode, "sandbox");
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

test("Web# 0.1.0: branding, version alignment, bilingual Windows installer, resident Computer Use, and GPT OAuth", () => {
  const pkg = JSON.parse(readFileSync("packages/web-sdk/package.json", "utf8"));
  assert.equal(pkg.name, "@websharp/sdk");
  assert.equal(pkg.version, "0.1.0");

  const cargoToml = readFileSync("crates/runtime/Cargo.toml", "utf8");
  assert.match(cargoToml, /^name\s*=\s*"websharp"/m);
  assert.match(cargoToml, /^version\s*=\s*"0\.1\.0"/m);

  for (const mfPath of [
    "packages/extension/manifest.json",
    "dist/extension/manifest.json",
    "dist/firefox/manifest.json",
    "dist/safari/manifest.json",
  ]) {
    const mf = JSON.parse(readFileSync(mfPath, "utf8"));
    assert.equal(mf.name, "Web#", `${mfPath} name must be Web#`);
    assert.equal(mf.version, "0.1.0", `${mfPath} version must be 0.1.0`);
  }

  // Windows installer: OS-language auto-switch, Open Extensions Page button, C# 5.0 syntax
  const setupCs = readFileSync("installer/Setup.cs", "utf8");
  const runtimeCs = readFileSync("installer/Runtime.cs", "utf8");
  assert.match(setupCs, /CultureInfo\.CurrentUICulture/);
  assert.match(runtimeCs, /CultureInfo\.CurrentUICulture/);
  assert.match(setupCs, /OpenExtensionsPage/);
  assert.match(setupCs, /打开插件管理页面/);
  assert.match(setupCs, /Open Extensions Page/);
  assert.ok(
    !setupCs.includes('"复制地址"') &&
      !setupCs.includes('"打开浏览器"') &&
      !setupCs.includes('"Open Browser"'),
    "Legacy Copy Link and Open Browser buttons must be removed from Setup.cs",
  );
  for (const pageUrl of [
    "edge://extensions",
    "about:addons",
    "opera://extensions",
    "chrome://extensions",
  ]) {
    assert.ok(
      setupCs.includes(pageUrl),
      `Setup.cs missing browser extensions URL: ${pageUrl}`,
    );
  }
  for (const [label, src] of [
    ["Setup.cs", setupCs],
    ["Runtime.cs", runtimeCs],
  ]) {
    assert.ok(
      !src.includes('$"'),
      `${label} must stay valid C# 5.0 (no $ interpolation)`,
    );
    assert.ok(
      !/\?\./.test(src),
      `${label} must stay valid C# 5.0 (no null-conditional ?.)`,
    );
    assert.ok(
      !/\bout\s+var\b/.test(src),
      `${label} must stay valid C# 5.0 (no out var)`,
    );
  }

  // Single-HTML WebSharp-Studio outputs embed favicons, Web# titles, Computer Use, and GPT OAuth
  for (const app of [
    "agent",
    "code",
    "video",
    "word",
    "ppt",
    "illustrator",
    "prompts",
  ]) {
    const html = readFileSync(`release/WebSharp-Studio/${app}.html`, "utf8");
    assert.match(html, /<title>Web# · /);
    assert.match(html, /<link rel="icon" type="image\/svg\+xml"/);
  }
  const agentHtml = readFileSync("release/WebSharp-Studio/agent.html", "utf8");
  assert.ok(
    agentHtml.includes("WebSharpCU") &&
      agentHtml.includes("GdipSaveImageToStream") &&
      agentHtml.includes("SetProcessDpiAwarenessContext"),
    "agent.html must embed pure Win32/GDI+ WebSharpCU worker",
  );
  assert.ok(
    !agentHtml.includes("-ReferencedAssemblies"),
    "agent.html must not pass -ReferencedAssemblies to Add-Type (prevents .NET 11 / PS7 CS1069 type-forwarding errors)",
  );
  assert.ok(
    agentHtml.includes("__WEBSHARP_CU_BOOT__:"),
    "agent.html must bootstrap Computer Use worker over stdin to stay under Windows 32,767-char CreateProcess limit",
  );
  assert.ok(
    !agentHtml.includes("-EncodedCommand ${"),
    "agent.html must not pass full worker script via -EncodedCommand",
  );
  assert.ok(
    agentHtml.includes("auto_screenshot") &&
      agentHtml.includes("computer_screenshot") &&
      agentHtml.includes("computer_ui_tree") &&
      agentHtml.includes("WDA_EXCLUDEFROMCAPTURE") &&
      agentHtml.includes("user_abort") &&
      agentHtml.includes("WaitForSettle"),
    "agent.html must include unified computer tool, full-screen capture-excluded overlay, Esc abort, and adaptive settle",
  );
  assert.ok(
    !agentHtml.includes("Codex Computer Use") &&
      !agentHtml.includes("Codex 风格") &&
      !agentHtml.includes("深色 (Codex)") &&
      !agentHtml.includes("AGY 蜂群") &&
      !agentHtml.includes("AGY Swarm") &&
      !agentHtml.includes("Antigravity-style"),
    "agent.html must not expose third-party product brand names in UI or prompts",
  );
  assert.ok(
    !agentHtml.includes("请输入 /cu shot"),
    "agent.html must use intuitive /cu mode instead of /cu shot",
  );
  assert.ok(
    agentHtml.includes("filePreviewPdf") &&
      agentHtml.includes("application/pdf") &&
      agentHtml.includes("word/document.xml"),
    "agent.html right sidebar must support PDF and multi-format file previews",
  );
  assert.ok(
    agentHtml.includes("unsandboxed"),
    "agent.html must gate Computer Use on unsandboxed mode",
  );
  assert.ok(
    agentHtml.includes("auth.openai.com/oauth/authorize"),
    "agent.html must embed GPT OAuth PKCE authorize endpoint",
  );
  assert.ok(
    agentHtml.includes("chatgpt.com/backend-api/codex/responses"),
    "agent.html must embed Responses SSE endpoint",
  );
  assert.ok(
    agentHtml.includes("websharp.agent.gptOAuthConfig.v1") &&
      !/client_id["']?\s*[:=]\s*["']app_[A-Za-z0-9]{10,}/.test(agentHtml) &&
      !/OPENAI_OAUTH_CLIENT_ID\s*=\s*["']app_/.test(agentHtml),
    "agent.html must use user-configured OAuth Client ID instead of a hardcoded first-party ID",
  );

  // 3-state extension presence detection (runtime zero-intrusion + saved grants fallback + optional static meta)
  const bridgeJs = readFileSync("dist/extension/bridge.js", "utf8");
  const workerJs = readFileSync("dist/extension/worker.js", "utf8");
  const uiJs = readFileSync("dist/extension/ui.js", "utf8");
  assert.ok(
    bridgeJs.includes("websharp.presence") &&
      bridgeJs.includes('meta[name="websharp"]'),
    "bridge.js must detect both runtime SDK presence and optional static websharp meta hint",
  );
  assert.ok(
    workerJs.includes("tab.signal") && workerJs.includes("tab.status"),
    "worker.js must track per-tab presence signals and serve tab.status",
  );
  assert.ok(
    uiJs.includes("This page isn't using Web# right now"),
    "popup UI must show calm idle state on ordinary sites without Web# activity or saved grants",
  );
  assert.ok(
    uiJs.includes("Download Web# Runtime") &&
      uiJs.includes("https://github.com/vexpaer/WebSharp/releases/latest"),
    "offline popup/dashboard card must link to Web# local runtime download page",
  );
  assert.ok(
    !uiJs.includes("presence-pill"),
    "popup status must live inside the header bar so all 8 permission switches fit within 590px without scrolling",
  );
  assert.ok(
    existsSync("FUTURE.md") &&
      existsSync("skills/websharp-dev/SKILL.md") &&
      existsSync("docs/guides/migration.md") &&
      existsSync("examples/minimal-single-html/build.mjs"),
    "FUTURE.md, AI Skill, migration guide, and minimal single-HTML template must exist",
  );
});

test("Extension 3-state presence detection: ordinary site stays idle, meta/sdk upgrades monotonically, navigation clears, non-UI callers isolated", async () => {
  const vm = await import("node:vm");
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
      alarms: { create: async () => {}, onAlarm: { addListener() {} } },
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
  vm.runInNewContext(readFileSync("dist/extension/worker.js", "utf8"), sandbox);
  const dispatch = (msg, sender) =>
    new Promise((resolve) => {
      for (const fn of listeners.onMessage) fn(msg, sender, resolve);
    });
  const popupSender = {
    id: EXT_ID,
    url: `chrome-extension://${EXT_ID}/popup.html`,
  };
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

test("Computer Use resident worker: pure Win32/GDI+ (zero CS1069), overlay lifecycle, timing & live stdin roundtrip", async () => {
  const { spawn } = await import("node:child_process");
  const cuSrc = readFileSync("examples/studio/agentComputerUse.ts", "utf8");

  // Extract WINDOWS_BOOTSTRAP_CMD, WINDOWS_RESIDENT_PS_SCRIPT, UNIX_BOOTSTRAP_CMD, UNIX_RESIDENT_PY_SCRIPT
  const psScriptMatch = cuSrc.match(
    /export const WINDOWS_RESIDENT_PS_SCRIPT = String\.raw`([\s\S]*?)`;/,
  );
  const pyScriptMatch = cuSrc.match(
    /export const UNIX_RESIDENT_PY_SCRIPT = String\.raw`([\s\S]*?)`;/,
  );
  assert.ok(psScriptMatch, "WINDOWS_RESIDENT_PS_SCRIPT must be present");
  assert.ok(pyScriptMatch, "UNIX_RESIDENT_PY_SCRIPT must be present");
  const psScript = psScriptMatch[1];
  const pyScript = pyScriptMatch[1];

  // Static guarantees preventing .NET 8-11 / PS7 Add-Type CS1069 regressions
  assert.ok(
    !psScript.includes("-ReferencedAssemblies"),
    "Windows C# worker must not pass -ReferencedAssemblies to Add-Type",
  );
  assert.ok(
    !psScript.includes("using System.Drawing") &&
      !psScript.includes("using System.Windows.Forms") &&
      !psScript.includes("Dictionary<"),
    "Windows C# worker must use pure Win32/GDI+ P/Invoke with zero System.Drawing/WinForms/Dictionary dependencies",
  );
  assert.ok(
    psScript.includes("WDA_EXCLUDEFROMCAPTURE") &&
      psScript.includes("SetOverlayActionTag") &&
      psScript.includes("WaitForSettle"),
    "Windows C# worker must include capture-excluded overlay, race-safe action tag, and WaitForSettle",
  );

  const runSession = (bin, args, scriptText, requests) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const msgs = [];
      let sentReqs = false;
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        reject(
          Error(
            `${bin} CU worker timed out. msgs=${JSON.stringify(msgs)} stderr=${err.slice(-600)}`,
          ),
        );
      }, 25000);

      child.stderr.on("data", (d) => {
        err += d.toString();
      });
      child.stdout.on("data", (d) => {
        out += d.toString();
        let nl;
        while ((nl = out.indexOf("\n")) !== -1) {
          const line = out.slice(0, nl).trim();
          out = out.slice(nl + 1);
          if (!line.startsWith("__WEBSHARP_CU__:")) continue;
          const rawJson = line.slice("__WEBSHARP_CU__:".length);
          let msg;
          try {
            msg = JSON.parse(rawJson);
          } catch (parseErr) {
            clearTimeout(timer);
            try {
              child.kill();
            } catch {}
            reject(
              Error(
                `${bin} CU wire JSON parse failed (${parseErr.message}): ${rawJson.slice(0, 500)} | stderr=${err.slice(-500)}`,
              ),
            );
            return;
          }
          msgs.push(msg);
          if (msg.fatal) {
            clearTimeout(timer);
            try {
              child.kill();
            } catch {}
            reject(Error(`${bin} CU fatal init error: ${msg.error}`));
            return;
          }
          if (msg.ready && !sentReqs) {
            sentReqs = true;
            for (const req of requests) {
              child.stdin.write(JSON.stringify(req) + "\n");
            }
            child.stdin.end();
          }
        }
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", () => {
        clearTimeout(timer);
        resolve({ msgs, err });
      });

      const bootLine =
        "__WEBSHARP_CU_BOOT__:" +
        Buffer.from(scriptText, "utf8").toString("base64") +
        "\n";
      child.stdin.write(bootLine);
    });

  if (process.platform === "win32") {
    const winBoot =
      "$ErrorActionPreference='Stop';if($PSStyle){$PSStyle.OutputRendering='PlainText'};[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);$b=[Console]::In.ReadLine();if($b -and $b.StartsWith('__WEBSHARP_CU_BOOT__:')){iex([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b.Substring(21))))}";
    assert.ok(winBoot.length < 450, "Windows bootstrap command must stay tiny");

    const shells = [];
    for (const candidate of ["pwsh", "powershell.exe"]) {
      const { spawnSync } = await import("node:child_process");
      const probe = spawnSync(candidate, ["-NoProfile", "-Command", "1"], {
        stdio: "ignore",
      });
      if (probe.status === 0) shells.push(candidate);
    }
    assert.ok(shells.length > 0, "Expected at least one PowerShell host on Windows");

    for (const sh of shells) {
      const { msgs } = await runSession(
        sh,
        ["-NoProfile", "-NonInteractive", "-Command", winBoot],
        psScript,
        [
          { id: "p1", op: "ping" },
          {
            id: "ov1",
            op: "overlay_show",
            main_text: "Web# Agent 正在使用电脑",
            esc_hint: "按 Esc 取消",
            action_tag: "测试中",
          },
          {
            id: "ov2",
            op: "overlay_status",
            action_tag: "批量动作",
          },
          {
            id: "b1",
            op: "batch",
            actions: [{ type: "list_windows" }, { type: "clipboard_read" }],
            auto_screenshot: false,
            action_tag: "枚举窗口",
          },
          { id: "s1", op: "screenshot", max_width: 640, quality: 70 },
          { id: "ov3", op: "overlay_hide" },
        ],
      );
      const readyMsg = msgs.find((m) => m.ready === true);
      assert.ok(readyMsg, `${sh}: WebSharpCU must compile via Add-Type and emit ready`);
      const pingMsg = msgs.find((m) => m.id === "p1");
      assert.equal(pingMsg?.ok, true, `${sh}: ping must succeed`);
      assert.equal(msgs.find((m) => m.id === "ov1")?.overlay, true, `${sh}: overlay_show must succeed`);
      assert.equal(msgs.find((m) => m.id === "ov2")?.overlay, true, `${sh}: overlay_status must succeed`);
      const batchMsg = msgs.find((m) => m.id === "b1");
      assert.equal(batchMsg?.ok, true, `${sh}: batch must succeed`);
      assert.ok(Array.isArray(batchMsg?.results) && batchMsg.results.length === 2);
      assert.equal(typeof batchMsg?.timing?.totalMs, "number", `${sh}: batch must include timing telemetry`);
      assert.equal(msgs.find((m) => m.id === "ov3")?.overlay, false, `${sh}: overlay_hide must succeed`);
      const shotMsg = msgs.find((m) => m.id === "s1");
      assert.ok(shotMsg, `${sh}: screenshot must return a response`);
      if (shotMsg.ok) {
        assert.ok(
          typeof shotMsg.dataBase64 === "string" && shotMsg.dataBase64.length > 100,
          `${sh}: screenshot must return valid JPEG base64`,
        );
      } else {
        // In non-interactive Windows CI session 0, BitBlt may legitimately fail; Add-Type/GDI+ init must NOT fail
        assert.match(String(shotMsg.error || ""), /BitBlt|GetDC/i);
      }
    }
  } else {
    const unixBoot =
      "python3 -u -c \"import base64,sys;b=sys.stdin.readline().strip();exec(base64.b64decode(b[21:]).decode('utf-8')) if b.startswith('__WEBSHARP_CU_BOOT__:') else None\"";
    const { msgs } = await runSession(
      "bash",
      ["-c", unixBoot],
      pyScript,
      [
        { id: "p1", op: "ping" },
        { id: "ov1", op: "overlay_show", action_tag: "test" },
        {
          id: "b1",
          op: "batch",
          actions: [{ type: "wait", ms: 25 }],
          auto_screenshot: false,
        },
        { id: "ov2", op: "overlay_hide" },
      ],
    );
    assert.ok(msgs.some((m) => m.ready === true), "Unix Python CU worker must emit ready");
    assert.equal(msgs.find((m) => m.id === "p1")?.ok, true);
    assert.equal(msgs.find((m) => m.id === "ov1")?.overlay, true);
    const b1 = msgs.find((m) => m.id === "b1");
    assert.equal(b1?.ok, true);
    assert.equal(b1?.results?.[0]?.action, "wait");
    assert.equal(typeof b1?.timing?.totalMs, "number");
    assert.equal(msgs.find((m) => m.id === "ov2")?.overlay, false);
  }
});
