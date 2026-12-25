import { contract, runtime, uuid, confirmSavedAccess } from "./runtime.mjs";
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
    const info = ok(await host.call("session.info", {}, { sessionId }));
    assert.equal(info.mode, "basic");
    assert.equal(info.localAccess, "sandbox");
    assert.equal(info.storageGranted, false);
    for (const spec of specs) {
      if (spec["x-permission"] === "session") continue;
      const op = spec.const;
      if (op === "fs.select") continue;
      const params =
        {
          "terminal.open": { shell: "cmd" },
          "process.spawn": { executable: process.execPath },
          "process.shell": { shell: "cmd", command: "echo test" },
          "service.launch": {
            protocol: "stdio-framed-v1",
            process: { executable: process.execPath },
          },
          "network.open": { url: "https://example.org/", method: "GET" },
        }[op] ?? {};
      if (
        op.startsWith("fs.") &&
        !["fs.storage.request", "fs.watch.subscribe"].includes(op)
      ) {
        const ref = { root: "host", path: rt.root };
        const handles = ["fs.readAt", "fs.writeAt", "fs.close"].includes(op);
        const result = await host.call(
          op,
          handles ? { handleId: uuid() } : { ref, from: ref, to: ref },
          { sessionId },
        );
        assert.equal(
          result.error.code,
          handles ? "DENIED" : "SANDBOX_RESTRICTED",
          op,
        );
        continue;
      }
      if (op === "fs.watch.subscribe") {
        params.ref = { root: "app", path: "" };
        assert.equal(
          (await host.call(op, params, { sessionId })).error.code,
          "DENIED",
          op,
        );
        continue;
      }
      const { error } = await host.call(op, params, { sessionId });
      assert.equal(error.code, "PERMISSION_REQUIRED", op);
      assert.equal(error.category, spec["x-permission"], op);
      assert.equal(error.canRemember, !!spec["x-remember"], op);
      if (op === "fs.storage.request") assert.equal(error.storageScope, true);
      if (op === "access.global.request") assert.equal(error.sensitive, true);
    }
    const appPrompt = (
      await host.call("fs.stat", { ref: { root: "app", path: "" } }, { sessionId })
    ).error;
    assert.equal(appPrompt.code, "PERMISSION_REQUIRED");
    assert.equal(appPrompt.storageScope, true);
    assert.equal(appPrompt.canRemember, true);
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
  await confirmSavedAccess(h,sessionId);
  let call = async (op, p = {}, meta = {}) =>
    ok(await h.call(op, p, { sessionId, ...meta }));
  const capabilities = (await call("session.info")).capabilities;
  assert.equal(
    (await h.call("proc.start", {}, { sessionId })).error.code,
    "NOT_SUPPORTED",
  );
  assert.equal(
    (
      await h.call(
        "fs.stat",
        { ref: { root: "host", path: rt.root } },
        { sessionId },
      )
    ).error.code,
    "SANDBOX_RESTRICTED",
  );
  assert.deepEqual(capabilities, specs.map((x) => x.const).sort());
  assert.equal(
    (await h.call("unknown", {}, { sessionId })).error.code,
    "NOT_SUPPORTED",
  );
  for (const [op, params] of [
    ["fs.stat", { ref: { path: rt.root } }],
    ["terminal.open", { shell: "cmd", command: "echo unexpected" }],
    ["terminal.open", { shell: "cmd", singletonKey: "" }],
    ["process.spawn", { executable: "cmd.exe", io: "pty" }],
    [
      "process.shell",
      { shell: "cmd", command: "echo test", executable: "cmd.exe" },
    ],
    ["job.stop", { id: uuid(), graceMs: 500 }],
    ["service.launch", { protocol: "stdio-framed-v1", startupTimeoutMs: 1000 }],
    ["fs.stat", { ref: { resourceId: uuid(), path: rt.root } }],
  ])
    assert.equal(
      (await h.call(op, params, { sessionId })).error.code,
      "INVALID_ARGUMENT",
    );
  const args = {
    executable: "powershell.exe",
    lifetime: "persistent",
    args: [
      "-NoProfile",
      "-Command",
      "Start-Sleep -Milliseconds 700; Write-Output 12345; exit 7",
    ],
  };
  const key = { operationKey: uuid() };
  const started = performance.now();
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
  await confirmSavedAccess(h2,sessionId);
  call = async (op, p = {}, meta = {}) =>
    ok(await h2.call(op, p, { sessionId, ...meta }));
  for (let i = 0; i < 100; i++) {
    if ((await call("job.get", { id: job.id })).state === "exited") break;
    await sleep(100);
  }
  const direct = await call("job.get", { id: job.id });
  const elapsed = Math.round(performance.now() - started);
  console.log("PowerShell", direct.executable, direct.state, elapsed, "ms");
  if (direct.state !== "exited") {
    for (const channel of ["stdout", "stderr"])
      console.log(
        channel,
        await admin.call("admin.logs", { id: job.id, channel }),
      );
    assert.fail("PowerShell did not finish: " + JSON.stringify(direct));
  }
  assert.ok(elapsed >= 700, "Start-Sleep must run before exit");
  const directError = ok(
    await admin.call("admin.logs", { id: job.id, channel: "stderr" }),
  ).text;
  assert.equal(direct.exitCode, 7, directError);
  assert.equal(directError, "", direct.executable + ": " + directError);
  assert.equal(
    readFileSync(join(rt.root, "spool", job.id + ".stdout.0"), "utf8").trim(),
    "12345",
  );
  console.log(
    "PASS grant scope, profile, operationKey, host exit, reconnect, stdout, nonzero exit",
  );
  const loopback = String.raw`
$ErrorActionPreference = 'Stop'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
try {
  try { $listener.Start() } catch {
    if ($_.Exception.GetBaseException().SocketErrorCode -ne 'AccessDenied') { throw }
    Write-Output 'LOOPBACK_DENIED'
    return
  }
  Write-Output ("PORT=" + $listener.LocalEndpoint.Port)
  if (-not [Net.IPAddress]::IsLoopback($listener.LocalEndpoint.Address)) { throw 'not loopback' }
} finally { $listener.Stop() }
`;
  const runScript = async (command, env = {}) => {
    const proc = await call("process.shell", {
      shell: "powershell",
      command,
      env,
      timeoutMs: 15000,
    });
    assert.equal(proc.localAccess, "sandbox");
    assert.doesNotMatch(proc.executable, /\\(?:Users|WindowsApps)\\/i);
    const logs = async (channel) =>
      (await admin.call("admin.logs", { id: proc.id, channel })).result?.text ||
      "";
    for (let n = 0; n < 180; n++) {
      const status = await call("job.get", { id: proc.id });
      const text = await logs("stdout");
      if (status.state === "exited") {
        const stderr = await logs("stderr");
        if (stderr && !text && !command.startsWith("Write-Error"))
          console.log(proc.executable, status.exitCode, stderr);
        return { text, exit: status.exitCode, stderr };
      }
      await sleep(100);
    }
    assert.fail("PowerShell did not exit: " + (await logs("stderr")));
  };
  const formatted = await runScript(
    [
      "$ErrorActionPreference='Stop'",
      "if(-not [Console]::IsInputRedirected -or $null -ne [Console]::In.ReadLine()){throw 'expected EOF'}",
      "foreach($d in @($env:TEMP,$env:TMP,$env:USERPROFILE,$env:HOME,$env:LOCALAPPDATA,$env:APPDATA,[IO.Path]::GetDirectoryName($env:PSModuleAnalysisCachePath))){[IO.File]::WriteAllText([IO.Path]::Combine($d,'probe.txt'),'ok'); Write-Output $d}",
      "Start-Sleep -Milliseconds 50",
      "if((Get-Location).ProviderPath.TrimEnd('\\') -ne [Environment]::CurrentDirectory.TrimEnd('\\')){throw 'invalid working directory'}",
      "Get-Location",
      "Write-Output 'PIPE_READY'",
      "exit 7",
    ].join("; "),
  );
  assert.equal(formatted.exit, 7, formatted.stderr);
  const paths = formatted.text.split(/\r?\n/).slice(0, 7);
  assert.equal(paths.length, 7);
  for (const path of paths)
    assert.match(path, /\\apps\\[a-f0-9]{32}\\(cache|data)($|\\)/i);
  assert.match(formatted.text, /Path\s+-+\s+(?:WebSharp|[a-z]):\\/i);
  assert.match(formatted.text, /PIPE_READY/);
  const failed = await runScript("Write-Error 'cmdlet-failed'");
  assert.equal(failed.exit, 1);
  assert.match(failed.stderr, /cmdlet-failed/);
  const overrides = await runScript(
    "Write-Output $env:HOME; Write-Output $env:TEMP; Write-Output $env:PSModuleAnalysisCachePath; if($env:TMP){throw 'TMP not removed'}",
    {
      home: "custom-home",
      Temp: "custom-temp",
      psmoduleanalysiscachepath: "custom-cache",
      TMP: null,
    },
  );
  assert.equal(overrides.exit, 0, overrides.stderr);
  assert.deepEqual(overrides.text.trim().split(/\r?\n/), [
    "custom-home",
    "custom-temp",
    "custom-cache",
  ]);
  const probe = await runScript(loopback);
  assert.equal(probe.exit, 0, probe.stderr);
  if (probe.text.trim() === "LOOPBACK_DENIED") {
    console.log("PASS sandbox reports OS loopback denial");
  } else {
    assert.match(probe.text.trim(), /^PORT=[1-9]\d*$/);
    console.log("PASS sandbox loopback bind and release on a dynamic port");
  }
  console.log("PASS AppContainer cmdlets, EOF, profile writes, overrides and text pipes");
  const env = await call("environment.inspect");
  assert.equal(env.platform, "windows");
  assert.ok(!("tools" in env));
  assert.equal((await call("environment.resolve", { tool: "cmd.exe" })).available, true);
  const term = await call("terminal.open", {
    shell: "cmd",
    cols: 80,
    rows: 25,
  });
  assert.equal(term.localAccess, "sandbox");
  await call("terminal.resize", { id: term.id, cols: 92, rows: 31 });
  await call("job.stop", { id: term.id, force: true });
  const ref = { root: "app", path: "测试 workspace" };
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
  const open = { shell: "cmd", cols: 80, rows: 24, lifetime: "session", singletonKey: "console" };
  const prompt = await h2.call("terminal.open", open, { sessionId });
  assert.equal(prompt.error.category, "terminal");
  assert.equal(prompt.error.localAccess, "sandbox");
  const current = await call("terminal.open", open, {
    decision: "once",
    revision: prompt.error.revision,
  });
  const same = await call("terminal.open", open, {
    decision: "once", revision: prompt.error.revision,
  });
  assert.equal(same.id, current.id);
  assert.equal(same.reused, true);
  const changed = { ...open, env: { SAMPLE: "other" } };
  const changedPrompt = await h2.call("terminal.open", changed, { sessionId });
  assert.equal((await h2.call("terminal.open", changed, {
    sessionId, decision: "once", revision: changedPrompt.error.revision,
  })).error.code, "CONFLICT");
  await config("tasks", "deny");
  ok(await h2.call("job.get", { id: current.id }, { sessionId }));
  const secondTab = await rt.host();
  const tab = {sessionId: ok(await secondTab.call("session.open", {}, {...a, doc:uuid()}))};
  const secondPrompt = await secondTab.call("terminal.open", open, tab);
  assert.equal(secondPrompt.error.code, "PERMISSION_REQUIRED");
  const otherTerminal = ok(await secondTab.call("terminal.open", open, {
    ...tab, decision: "once", revision: secondPrompt.error.revision,
  }));
  assert.notEqual(otherTerminal.id, current.id);
  assert.equal((await secondTab.call("job.get", {id:current.id}, tab)).error.code, "DENIED");
  assert.equal((await h2.call("job.get", {id:otherTerminal.id}, {sessionId})).error.code, "DENIED");
  ok(await secondTab.call("session.close", {}, tab));
  secondTab.close();
  assert.equal((await call("job.get", {id:current.id})).state, "running");
  console.log("PASS singleton reuse is session-local and checks launch parameters");
  assert.equal(
    (await h2.call("job.list", {}, { sessionId })).error.code,
    "DENIED",
  );
  await config("terminal", "deny");
  assert.equal(
    (
      await h2.call(
        "process.shell",
        { shell: "cmd", command: "echo ok" },
        { sessionId },
      )
    ).error.code,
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
  const subscribe = { ref: { root: "app", path: "" }, recursive: false };
  assert.equal(
    (await request("fs.watch.subscribe", subscribe)).error.code,
    "DENIED",
  );
  const storageAsk = await request("fs.storage.request", {});
  assert.equal(storageAsk.error.code, "PERMISSION_REQUIRED");
  assert.equal(storageAsk.error.storageScope, true);
  assert.equal(
    ok(
      await request("fs.storage.request", {}, {
        decision: "always",
        revision: storageAsk.error.revision,
      }),
    ).ref.root,
    "app",
  );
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
  assert.equal((await request("fs.stat", subscribe)).result.kind, "directory");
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
    "PASS workspace storage gating and monitoring scoped to file policy and revoked live",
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
    (await after.call("process.spawn", args, { sessionId })).error.code,
    "DENIED",
  );
  assert.equal(
    (await after.call("terminal.open", open, { sessionId })).error.code,
    "PERMISSION_REQUIRED",
  );
  ok(await after.call("grant.localAccess", { localAccess: "none" }, a));
  sessionId = ok(await after.call("session.open", {}, a));
  assert.equal(
    (await after.call("fs.storage.request", {}, { sessionId })).error.code,
    "DENIED",
  );
  assert.equal(
    (await after.call("terminal.open", open, { sessionId })).error.code,
    "DENIED",
  );
  assert.equal(
    (await after.call("access.global.request", {}, { sessionId })).error.code,
    "DENIED",
  );
  ok(await after.call("grant.localAccess", { localAccess: "sandbox" }, a));
  sessionId = ok(await after.call("session.open", {}, a));
  const globalAsk = await after.call("access.global.request", {}, { sessionId });
  assert.equal(globalAsk.error.code, "PERMISSION_REQUIRED");
  assert.equal(globalAsk.error.sensitive, true);
  assert.equal(
    ok(
      await after.call(
        "access.global.request",
        {},
        { sessionId, decision: "once", revision: globalAsk.error.revision },
      ),
    ).localAccess,
    "global",
  );
  assert.equal(
    ok(
      await after.call(
        "fs.stat",
        { ref: { root: "host", path: rt.root } },
        { sessionId },
      ),
    ).kind,
    "directory",
  );
  console.log(
    "PASS live job controls, 3-tier local access boundary, sensitive global request and persistent category policy",
  );
} finally {
  await rt.close();
}
