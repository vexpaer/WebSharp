import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
});

test("frozen v2.0 SDK stays compatible with enriched Phase 1 runtime responses", async () => {
  assert.equal(typeof frozenSdk.connect, "function");
  assert.equal(typeof frozenSdk.autoConnect, "function");
  await assert.rejects(frozenSdk.connect(), (e) => e.code === "NOT_CONNECTED");

  await withMockWindow(
    "https://legacy-app.example/index.html",
    (msg) => {
      if (msg.bridge !== "positron.request") return;
      assert.equal(msg.v, 2);
      if (msg.op === "session.open") {
        return {
          bridge: "positron.response",
          id: msg.id,
          ok: true,
          result: "sid-v2-legacy",
        };
      }
      if (msg.op === "session.info") {
        return {
          bridge: "positron.response",
          id: msg.id,
          ok: true,
          result: {
            origin: "https://legacy-app.example",
            mode: "basic",
            capabilities: [...BASELINE_V2_OPS, "session.probe"],
            // Additive Phase 1 fields must not break frozen v2.0 SDK
            protocolVersion: 2,
            runtimeVersion: "0.2.0",
            platform: "linux",
            identity: { mode: "https" },
          },
        };
      }
      if (msg.op === "session.close") {
        return {
          bridge: "positron.response",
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
          bridge: "positron.response",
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
          bridge: "positron.response",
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
          bridge: "positron.response",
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
              appId: "dev.positron.agent",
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
      if (msg.bridge !== "positron.request") return;
      if (msg.op === "session.open") {
        return {
          bridge: "positron.response",
          id: msg.id,
          ok: true,
          result: "sid-1",
        };
      }
      if (msg.op === "session.info") {
        return {
          bridge: "positron.response",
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
          bridge: "positron.response",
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

      dispatch({ bridge: "positron.state", refresh: true });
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
