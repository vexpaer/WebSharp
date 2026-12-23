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
      console.log(channel, await admin.call("admin.logs", { id: job.id, channel }));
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
  const callback = String.raw`
$ErrorActionPreference='Stop'
try {
  $l = [System.Net.HttpListener]::new()
  $l.Prefixes.Add('http://localhost:1455/')
  $l.Start()
} catch {
  Write-Output '__WEBSHARP_OAUTH__:{"listening":false,"error":"listener_unavailable"}'
  return
}
Write-Output '__WEBSHARP_OAUTH__:{"listening":true}'
try {
  while ($true) {
    $ctx = $l.GetContext()
    $req = $ctx.Request
    if ($req.Url.AbsolutePath -eq '/auth/callback') {
      $code = $req.QueryString['code']
      $state = $req.QueryString['state']
      $err = $req.QueryString['error']
      $html = '<!doctype html><html><meta charset="utf-8"><title>Web# OAuth</title><body>OK</body></html>'
      $buf = [System.Text.Encoding]::UTF8.GetBytes($html)
      $ctx.Response.ContentType = 'text/html; charset=utf-8'
      $ctx.Response.ContentLength64 = $buf.Length
      $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
      $ctx.Response.Close()
      $obj = @{ code = $code; state = $state; error = $err } | ConvertTo-Json -Compress
      Write-Output ('__WEBSHARP_OAUTH__:' + $obj)
      break
    } else {
      $ctx.Response.StatusCode = 404
      $ctx.Response.Close()
    }
  }
} finally {
  $l.Stop()
}
`;
  const listening = "Write-Output '__WEBSHARP_OAUTH__:{\"listening\":true}'";
  const runScript = async (command, env = {}) => {
    const proc = await call("proc.start", {
      shell: "powershell",
      io: "pipes",
      command,
      env,
      timeoutMs: 15000,
    });
    assert.equal(proc.sandboxMode, "sandbox");
    assert.doesNotMatch(proc.executable, /\\(?:Users|WindowsApps)\\/i);
    const logs = async (channel) =>
      (await admin.call("admin.logs", { id: proc.id, channel })).result?.text ||
      "";
    let sent = false;
    for (let n = 0; n < 180; n++) {
      const status = await call("job.get", { id: proc.id });
      const text = await logs("stdout");
      if (status.state === "exited") {
        const stderr = await logs("stderr");
        if (stderr && !text && !command.startsWith("Write-Error"))
          console.log(proc.executable, status.exitCode, stderr);
        return { text, exit: status.exitCode, stderr };
      }
      if (
        command === callback &&
        !sent &&
        text.includes('__WEBSHARP_OAUTH__:{"listening":true}')
      ) {
        sent = true;
        const response = await fetch(
          "http://localhost:1455/auth/callback?code=fixture&state=local-test",
          { redirect: "error", signal: AbortSignal.timeout(4000) },
        );
        assert.equal(response.status, 200);
        await response.text();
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
      listening,
      "exit 7",
    ].join("; "),
  );
  assert.equal(formatted.exit, 7, formatted.stderr);
  const paths = formatted.text.split(/\r?\n/).slice(0, 7);
  assert.equal(paths.length, 7);
  for (const path of paths)
    assert.match(path, /\\apps\\[a-f0-9]{32}\\(cache|data)($|\\)/i);
  assert.match(formatted.text, /Path\s+-+\s+(?:WebSharp|[a-z]):\\/i);
  assert.match(formatted.text, /__WEBSHARP_OAUTH__:\{"listening":true\}/);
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
  const auth = await runScript(callback);
  assert.equal(auth.exit, 0, auth.stderr);
  const events = auth.text
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      assert(line.startsWith("__WEBSHARP_OAUTH__:"));
      return JSON.parse(line.split("__WEBSHARP_OAUTH__:")[1]);
    });
  if (events[0].listening) {
    assert.equal(events[1].code, "fixture");
    assert.equal(events[1].state, "local-test");
  } else
    assert.deepEqual(events, [
      { listening: false, error: "listener_unavailable" },
    ]);
  console.log(
    "PASS AppContainer cmdlets, EOF, profile writes, overrides, OAuth marker and callback",
    events[0],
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
