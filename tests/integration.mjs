import { contract, runtime, uuid } from "./runtime.mjs";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { readFileSync } from "node:fs";
const rt = await runtime();
const a = { origin: "https://example.org:8443", doc: uuid() },
  b = { ...a, origin: "https://example.org" };
const ok = (r) => {
  assert(r.ok, JSON.stringify(r));
  return r.result;
};
try {
  const admin = await rt.host(),
    h = await rt.host();
  const specs = contract.op.oneOf;
  assert.equal(h.hello.result.protocol, contract.v.const);
  assert.equal(
    (await h.call("session.open", {}, { ...a, v: contract.v.const - 1 })).error
      .code,
    "VERSION_MISMATCH",
  );
  async function checkUnprivileged(host, ctx) {
    const sessionId = ok(await host.call("session.open", {}, ctx));
    assert.equal(
      ok(await host.call("session.info", {}, { sessionId })).mode,
      "basic",
    );
    for (const spec of specs) {
      if (spec["x-permission"] === "session") continue;
      const op = spec.const;
      const params =
        op === "fs.select"
          ? { kind: "directory", access: "readwrite" }
          : op === "network.open"
            ? { url: "https://example.org/", method: "GET" }
            : {};
      const { error } = await host.call(op, params, { sessionId });
      assert.equal(error.code, "PERMISSION_REQUIRED", op);
      assert.equal(error.category, spec["x-permission"], op);
      assert.equal(error.canRemember, !!spec["x-remember"], op);
    }
    for (const params of [
      { kind: "file", access: "create" },
      { kind: "directory", access: "full" },
      { kind: "directory", access: "read", path: rt.root },
    ]) {
      assert.equal(
        (await host.call("fs.select", params, { sessionId })).error.code,
        "INVALID_ARGUMENT",
      );
    }
    ok(await host.call("session.close", {}, { sessionId }));
  }
  await checkUnprivileged(h, a);
  assert.deepEqual(ok(await admin.call("admin.status")).grants, []);
  for (const mode of ["unknown", "limited"]) {
    assert.equal(
      (await admin.call("grant.approve", { mode }, a)).error.code,
      "INVALID_ARGUMENT",
    );
  }
  const peer = await rt.host();
  const first = ok(await h.call("session.open", {}, a));
  const second = ok(await peer.call("session.open", {}, { ...a, doc: uuid() }));
  const inspect = async (host, sessionId, decision) => {
    const q = await host.call("environment.inspect", {}, { sessionId });
    if (!decision) return q;
    return host.call(
      "environment.inspect",
      {},
      { sessionId, decision, revision: q.error.revision },
    );
  };
  assert.equal((await inspect(h, first, "deny")).error.code, "DENIED");
  assert.equal((await inspect(peer, second)).error.code, "DENIED");
  ok(await admin.call("grant.revoke", {}, a));
  assert.equal((await inspect(peer, second)).error.code, "SESSION_EXPIRED");
  assert.equal((await inspect(h, first)).error.code, "SESSION_EXPIRED");
  peer.close();
  console.log(
    "PASS first decision shared by open tabs, revocation closes both",
  );
  ok(await admin.call("grant.approve", { mode: "full" }, a));
  await checkUnprivileged(h, b);
  const other = await rt.host({ profile: uuid(), token: uuid() });
  await checkUnprivileged(other, a);
  let sessionId = ok(await h.call("session.open", {}, a));
  let call = async (op, p = {}, meta = {}) =>
    ok(await h.call(op, p, { sessionId, ...meta }));
  const capabilities = (await call("session.info")).capabilities;
  assert.deepEqual(capabilities, specs.map((x) => x.const).sort());
  assert.equal(
    (await h.call("unknown", {}, { sessionId })).error.code,
    "NOT_SUPPORTED",
  );
  for (const [op, params] of [
    ["job.stop", { id: uuid(), graceMs: 500 }],
    ["service.launch", { protocol: "stdio-framed-v1", startupTimeoutMs: 1000 }],
    ["fs.stat", { ref: { resourceId: uuid(), path: rt.root } }],
  ])
    assert.equal(
      (await h.call(op, params, { sessionId })).error.code,
      "INVALID_ARGUMENT",
    );
  const args = {
    // Exercise raw pipe output independent of PowerShell's host formatting
    // and user profile initialization in a Windows AppContainer.
    executable: process.execPath,
    lifetime: "persistent",
    args: [
      "-e",
      "setTimeout(() => { process.stdout.write('12345'); process.exitCode = 7 }, 700)",
    ],
  };
  const key = { operationKey: uuid() };
  const job = await call("process.spawn", args, key);
  assert.equal((await call("process.spawn", args, key)).id, job.id);
  assert.equal(
    (
      await h.call(
        "process.spawn",
        { ...args, args: [] },
        { sessionId, ...key },
      )
    ).error.code,
    "CONFLICT",
  );
  h.close();
  await sleep(150);
  const h2 = await rt.host();
  sessionId = ok(await h2.call("session.open", {}, { ...a, doc: uuid() }));
  call = async (op, p = {}, meta = {}) =>
    ok(await h2.call(op, p, { sessionId, ...meta }));
  for (let i = 0; i < 100; i++) {
    if ((await call("job.get", { id: job.id })).state === "exited") break;
    await sleep(100);
  }
  assert.equal((await call("job.get", { id: job.id })).exitCode, 7);
  assert.equal(
    readFileSync(join(rt.root, "spool", job.id + ".stdout.0"), "utf8"),
    "12345",
  );
  console.log(
    "PASS grant scope, profile, operationKey, host exit, reconnect, stdout, nonzero exit",
  );
  const term = await call("terminal.open", {
    shell: "cmd",
    cols: 80,
    rows: 25,
  });
  await call("terminal.resize", { id: term.id, cols: 92, rows: 31 });
  await call("job.stop", { id: term.id, force: true });
  const ref = { path: join(rt.root, "测试 workspace") };
  await call("fs.mkdir", { ref });
  assert.equal((await call("fs.stat", { ref })).kind, "directory");
  await call("fs.remove", { ref });
  ok(await admin.call("grant.revoke", {}, a));
  assert.equal(
    (await h2.call("job.list", {}, { sessionId })).error.code,
    "SESSION_EXPIRED",
  );
  console.log("PASS ConPTY launch/resize, Unicode paths, revocation");
  sessionId = ok(await h2.call("session.open", {}, a));
  const config = (category, policy) =>
    admin.call("grant.policy", { category, policy }, a).then(ok);
  const open = { shell: "cmd", cols: 80, rows: 24, lifetime: "session" };
  const prompt = await h2.call("terminal.open", open, { sessionId });
  assert.equal(prompt.error.category, "terminal");
  const current = await call("terminal.open", open, {
    decision: "once",
    revision: prompt.error.revision,
  });
  await config("tasks", "deny");
  ok(await h2.call("job.get", { id: current.id }, { sessionId }));
  assert.equal(
    (await h2.call("job.list", {}, { sessionId })).error.code,
    "DENIED",
  );
  await config("terminal", "deny");
  assert.equal(
    (await h2.call("process.shell", {}, { sessionId })).error.code,
    "DENIED",
  );
  assert.equal(
    (await h2.call("job.input.open", { id: current.id }, { sessionId })).error
      .code,
    "DENIED",
  );
  await config("terminal", "ask");
  await config("tasks", "ask");
  assert.equal(
    (await h2.call("job.input.open", { id: current.id }, { sessionId })).error
      .code,
    "PERMISSION_REQUIRED",
  );
  ok(await admin.call("admin.stop", { id: current.id, force: true }));
  const request = (op, params, meta = {}) =>
    h2.call(op, params, { sessionId, ...meta });
  const subscribe = { ref: { path: rt.root }, recursive: false };
  const monitor = await request("fs.watch.subscribe", subscribe);
  assert.equal(monitor.error.category, "monitor");
  const watch = ok(
    await request("fs.watch.subscribe", subscribe, {
      decision: "always",
      revision: monitor.error.revision,
    }),
  );
  assert.ok(watch.ticket);
  await config("monitor", "deny");
  assert.equal(
    (await request("fs.watch.subscribe", subscribe)).error.code,
    "DENIED",
  );
  assert.equal(
    (await request("fs.stat", subscribe)).error.code,
    "PERMISSION_REQUIRED",
  );
  await config("monitor", "ask");
  assert.equal(
    (await request("fs.watch.subscribe", subscribe)).error.code,
    "PERMISSION_REQUIRED",
  );
  for (const policy of ["deny", "selected"]) {
    await config("files", policy);
    assert.equal(
      (await request("fs.watch.subscribe", subscribe)).error.code,
      "DENIED",
    );
  }
  await config("files", "ask");
  console.log(
    "PASS monitoring is independent, scoped to file policy and revoked live",
  );

  const shell = { shell: "powershell", command: "Start-Sleep -Seconds 30" };
  const persistent = { ...shell, lifetime: "persistent" };
  const launches = [
    ["process.spawn", args],
    ["process.shell", persistent],
    ["terminal.open", { ...open, lifetime: "persistent" }],
    ["service.launch", { protocol: "stdio-framed-v1", process: args }],
  ];
  await config("background", "deny");
  for (const [op, p] of launches)
    assert.equal((await request(op, p)).error.code, "DENIED");
  const fg = await request("process.shell", shell);
  assert.equal(fg.error.code, "PERMISSION_REQUIRED");
  assert.equal(fg.error.category, "terminal");
  const foreground = ok(
    await request("process.shell", shell, {
      decision: "once",
      revision: fg.error.revision,
    }),
  );
  assert.equal(foreground.lifetime, "session");
  await config("background", "ask");
  for (const [op, p] of launches)
    assert.equal((await request(op, p)).error.background, true);
  const bg = await request("terminal.open", launches[2][1]);
  const background = ok(
    await request("terminal.open", launches[2][1], {
      decision: "always",
      revision: bg.error.revision,
    }),
  );
  assert.equal(background.lifetime, "persistent");
  const stateOf = async (id) =>
    ok(await admin.call("admin.status")).jobs.find((j) => j.id === id).state;
  const disable = { category: "background", policy: "deny" };
  assert.equal(
    (await admin.call("grant.policy", disable, a)).error.code,
    "CONFLICT",
  );
  assert.equal(await stateOf(background.id), "running");
  ok(await admin.call("grant.policy", { ...disable, stop: true }, a));
  assert.notEqual(await stateOf(background.id), "running");
  assert.equal(await stateOf(foreground.id), "running");
  await config("background", "ask");
  assert.equal(
    (await request("terminal.open", launches[2][1])).error.code,
    "PERMISSION_REQUIRED",
  );
  ok(await request("session.close", {}));
  assert.notEqual(await stateOf(foreground.id), "running");
  sessionId = ok(await h2.call("session.open", {}, a));
  console.log(
    "PASS combined background consent, foreground isolation, reset and session cleanup",
  );
  await config("programs", "deny");
  ok(await h2.call("session.close", {}, { sessionId }));
  await rt.restart();
  const after = await rt.host();
  sessionId = ok(await after.call("session.open", {}, a));
  assert.equal(
    (await after.call("process.spawn", {}, { sessionId })).error.code,
    "DENIED",
  );
  assert.equal(
    (await after.call("terminal.open", open, { sessionId })).error.code,
    "PERMISSION_REQUIRED",
  );
  console.log(
    "PASS live job controls, no implicit regrant and persistent category policy",
  );
} finally {
  await rt.close();
}
