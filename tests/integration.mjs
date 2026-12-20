import { runtime, uuid } from "./runtime.mjs";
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
  assert.equal(
    (await h.call("session.open", {}, a)).error.code,
    "AUTH_REQUIRED",
  );
  ok(await admin.call("grant.approve", { mode: "full", remember: true }, a));
  assert.equal(
    (await h.call("session.open", {}, b)).error.code,
    "AUTH_REQUIRED",
  );
  const other = await rt.host({ profile: uuid(), token: uuid() });
  assert.equal(
    (await other.call("session.open", {}, a)).error.code,
    "AUTH_REQUIRED",
  );
  let sessionId = ok(await h.call("session.open", {}, a));
  let call = async (op, p = {}, meta = {}) =>
    ok(await h.call(op, p, { sessionId, ...meta }));
  const args = {
    executable: "pwsh",
    args: [
      "-NoProfile",
      "-Command",
      "Start-Sleep -Milliseconds 700; Write-Output 12345; exit 7",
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
  assert.match(
    readFileSync(join(rt.root, "spool", job.id + ".stdout.0"), "utf8"),
    /12345/,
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
} finally {
  await rt.close();
}
