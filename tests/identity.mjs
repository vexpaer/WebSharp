// Exercise the public signing CLI and native IPC against a disposable profile.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyFileSync, writeFileSync, truncateSync } from "node:fs";
import { runtime, uuid } from "./runtime.mjs";

const rt = await runtime();
const path = (name) => join(rt.root, name);
const url = (file) => pathToFileURL(file).href;
const ok = (r) => {
  assert.ok(r.ok, r.error?.code);
  return r.result;
};
function cli(...args) {
  const r = spawnSync(rt.bin("websharp"), args, {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
async function open(origin, credentials, scriptHash) {
  const h = await rt.host(credentials);
  const sessionId = ok(
    await h.call("session.open", {}, { origin, doc: uuid(), scriptHash }),
  );
  const invoke = (op, params = {}, extra = {}) =>
    h.call(op, params, { sessionId, ...extra });
  const inspect = (extra = {}) => invoke("environment.inspect", {}, extra);
  const choice = (choice, revision) =>
    invoke("grant.review", { choice }, { revision });
  const allow = async () => {
    const { error } = await inspect();
    assert.equal(error.code, "PERMISSION_REQUIRED");
    assert.equal(error.canRemember, true);
    ok(await inspect({ decision: "always", revision: error.revision }));
  };
  return { inspect, invoke, allow, choice, close: h.close };
}
try {
  const a = path("one.html"),
    b = path("two.html"),
    key = path("sign.key");
  const v1 = "<!doctype html><title>first</title>",
    v2 = "<!doctype html><title>second</title>";
  writeFileSync(a, v1);
  copyFileSync(a, b);
  const first = await open(url(a));
  await first.allow();
  const copy = await open(url(b));
  ok(await copy.inspect());
  const admin = await rt.host();
  const grants = () =>
    admin
      .call("admin.status")
      .then(ok)
      .then((r) => r.grants);
  const [g] = await grants();
  assert.equal((await grants()).length, 1);
  assert.equal(g.origin, "sha256:" + cli("verify", a).identity.sha256);
  assert.equal(
    (await admin.call("session.open", {}, { origin: g.origin, doc: uuid() }))
      .error.code,
    "DENIED",
  );
  writeFileSync(a, v2);
  assert.equal(
    (await (await open(url(a))).inspect()).error.code,
    "PERMISSION_REQUIRED",
  );
  ok(await admin.call("grant.revoke", {}, { origin: g.origin }));
  assert.equal((await copy.inspect()).error.code, "SESSION_EXPIRED");
  assert.equal((await first.inspect()).error.code, "SESSION_EXPIRED");
  console.log(
    "PASS unsigned update, identical copies, shared revocation, native-only resolution",
  );

  cli("keygen", "--out", key);
  assert.throws(() => cli("keygen", "--out", key));
  const sign = (file, id = "org.example.demo") =>
    cli("sign", file, "--key", key, "--app", id);
  sign(a);
  await (await open(url(a))).allow();
  await rt.restart();
  sign(b);
  ok(await (await open(url(b))).inspect());
  assert.equal(
    (await (await open(url(b), { profile: uuid(), token: uuid() })).inspect())
      .error.code,
    "PERMISSION_REQUIRED",
  );
  sign(b, "org.example.other");
  assert.equal(
    (await (await open(url(b))).inspect()).error.code,
    "PERMISSION_REQUIRED",
  );
  console.log(
    "PASS signed update, profile and app ID isolation, key overwrite rejected",
  );

  truncateSync(a, 64 * 1024 * 1024 + 1);
  const unknown = await open(url(a));
  const info = ok(await unknown.invoke("session.info"));
  assert.equal(info.identity.mode, "unverified");
  assert.equal(info.localAccess, "sandbox");
  assert.equal(info.grantOrigin, url(a));
  assert.equal(
    (await unknown.invoke("access.global.request")).error.code,
    "DENIED",
  );
  const suspect = (await unknown.inspect()).error;
  assert.equal(suspect.code, "IDENTITY_REVIEW_REQUIRED");
  ok(await unknown.choice("keep", suspect.revision));
  ok(await unknown.inspect());
  assert.equal(
    (await unknown.invoke("system.snapshot")).error.canRemember,
    false,
  );
  writeFileSync(b, "<script src = './lib.js'></script>");
  sign(b);
  const external = await open(url(b));
  assert.equal(
    (await external.invoke("access.global.request")).error.code,
    "DENIED",
  );
  const ask = (await external.inspect()).error;
  assert.equal(ask.canRemember, false);
  assert.equal(ask.identity.hasExternalScripts, true);
  assert.equal(
    (await external.inspect({ decision: "always", revision: ask.revision }))
      .error.code,
    "PERMISSION_REQUIRED",
  );
  console.log(
    "PASS unavailable file review, sandbox and external script limits",
  );

  const online = "https://settings.example";
  const policy = async (origin, category, policy) =>
    ok(await dashboard.call("grant.policy", { category, policy }, { origin }));
  const dashboard = await rt.host();
  const live = await open(online),
    other = await open(online);
  const expectAccess = async (page, op, code) => {
    const result = await page.invoke(op);
    assert.equal(result.error?.code, code, op);
    return result.error?.revision;
  };
  const review = "IDENTITY_REVIEW_REQUIRED";
  await expectAccess(live, "job.list", "PERMISSION_REQUIRED");
  await policy(online, "tasks", "list");
  const later = await open(online);
  for (const page of [live, other, later])
    await expectAccess(page, "job.list", review);
  ok(await live.choice("keep", await expectAccess(live, "job.list", review)));
  ok(
    await other.choice("fresh", await expectAccess(other, "job.list", review)),
  );
  ok(
    await later.choice("reject", await expectAccess(later, "job.list", review)),
  );
  await policy(online, "tasks", "list");
  await policy(online, "system", "metrics");
  await expectAccess(live, "job.list");
  await expectAccess(other, "system.snapshot", "PERMISSION_REQUIRED");
  await expectAccess(later, "system.snapshot", "DENIED");
  const stale = await expectAccess(live, "system.snapshot", review);
  await policy(online, "system", "deny");
  assert.equal((await live.choice("keep", stale)).error.code, "REVOKED");
  await policy(online, "tasks", "deny");
  for (const page of [live, other, later])
    await expectAccess(page, "job.list", "DENIED");

  writeFileSync(b, v2);
  sign(b);
  const verified = await open(url(b));
  await policy(url(b), "system", "metrics");
  await expectAccess(verified, "system.snapshot");
  console.log(
    "PASS dashboard grant review for live and new pages, scoped updates, local identity, fresh and refused peers",
  );

  const web = "https://updates.test";
  const version = (hash) => open(web, undefined, hash);
  const hash = "1".repeat(64);
  const next = "2".repeat(64);
  await (await version(hash)).allow();
  ok(await (await version(hash)).inspect());
  for (const hint of [undefined, "invalid", next]) {
    const changed = await version(hint);
    const check = (await changed.inspect()).error;
    assert.equal(check.code, review);
    ok(await changed.choice("keep", check.revision));
    ok(await changed.inspect());
  }
  const changed = await version(next);
  const staleReview = (await changed.inspect()).error;
  assert.equal(staleReview.code, review);
  ok(await changed.choice("trust", staleReview.revision));
  ok(await (await version()).inspect());
  assert.equal((await (await open(web + ":8443", undefined, next)).inspect()).error.code,
    "PERMISSION_REQUIRED");
  await policy(web, "system", "ask");
  assert.equal((await (await version(hash)).inspect()).error.code, "PERMISSION_REQUIRED");
  console.log("PASS script hint, one-time review, origin trust, port isolation and revocation");

  const site = "https://sample.test";
  const peer = await open(site);
  const original = await open(site);
  await original.allow();
  const previous = (await peer.inspect()).error;
  assert.equal(previous.code, "IDENTITY_REVIEW_REQUIRED");
  const manager = await rt.host();
  ok(
    await manager.call(
      "grant.policy",
      { category: "system", policy: "ask" },
      { origin: site },
    ),
  );
  assert.equal(
    (await peer.choice("keep", previous.revision)).error.code,
    "REVOKED",
  );
  await original.allow();
  const fresh = await open(site);
  const check = (await fresh.inspect()).error;
  assert.equal(check.code, "IDENTITY_REVIEW_REQUIRED");
  assert.equal(
    (await fresh.inspect({ decision: "once", revision: check.revision })).error
      .code,
    "IDENTITY_REVIEW_REQUIRED",
  );
  ok(await fresh.choice("fresh", check.revision));
  const request = (await fresh.inspect()).error;
  assert.equal(request.code, "PERMISSION_REQUIRED");
  assert.equal(request.canRemember, false);
  ok(await fresh.inspect({ decision: "once", revision: request.revision }));
  assert.equal((await fresh.inspect()).error.code, "PERMISSION_REQUIRED");
  const accepted = await open(site);
  ok(await accepted.choice("keep", (await accepted.inspect()).error.revision));
  ok(await accepted.inspect());
  assert.equal(
    (await accepted.invoke("system.snapshot")).error.code,
    "PERMISSION_REQUIRED",
  );
  const blocked = await open(site);
  ok(await blocked.choice("reject", (await blocked.inspect()).error.revision));
  assert.equal((await blocked.inspect()).error.code, "DENIED");
  console.log(
    "PASS review cannot widen permissions, stale prompt, peer tabs, fresh, keep and reject",
  );
} finally {
  await rt.close();
}
