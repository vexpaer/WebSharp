import { runtime, uuid, confirmSavedAccess } from "./runtime.mjs";
import { writeFileSync, mkdirSync, renameSync, utimesSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const rt = await runtime();
try {
  const h = await rt.host(),
    ctx = { origin: "https://workspace.test", doc: uuid() };
  await h.call("grant.approve", { mode: "full" }, ctx);
  await h.call("grant.sandbox", { sandboxMode: "unsandboxed" }, ctx);
  const sessionId = (await h.call("session.open", {}, ctx)).result;
  await confirmSavedAccess(h, sessionId);
  const path = join(rt.root, "directory"),
    total = Number(process.env.FILE_COUNT || 100000);
  mkdirSync(path);
  for (let i = 0; i < total; i++) writeFileSync(join(path, String(i)), "");
  console.log("Created", total);
  let cursor,
    first,
    requests = 0;
  const peer = await rt.host();
  const peerId = (await peer.call("session.open", {}, { ...ctx, doc: uuid() }))
    .result;
  await confirmSavedAccess(peer, peerId);
  const page = (cursor, client = h, session = sessionId) =>
    client.call(
      "fs.list",
      { ref: { root: "host", path }, limit: 1, cursor },
      { sessionId: session },
    );
  if (total > 1) {
    const token = (await page()).result.next;
    assert.ok(token);
    assert.equal((await page(token, peer, peerId)).error.code, "CONFLICT");
    assert.ok((await page(token)).ok);
    assert.equal((await page(token)).error.code, "CONFLICT");
    console.log("PASS foreign cursor rejected, owner can resume, no replay");
  }
  const seen = new Set(),
    start = performance.now();
  do {
    const result = await h.call(
      "fs.list",
      { ref: { root: "host", path }, limit: 1000, cursor },
      { sessionId },
    );
    assert.ok(result.ok, result.error?.code);
    requests++;
    for (const row of result.result.items) seen.add(row.name);
    cursor = result.result.next;
    first ??= cursor;
  } while (cursor);
  const elapsed = performance.now() - start;
  assert.equal(seen.size, total);
  if (first)
    assert.equal(
      (
        await h.call(
          "fs.list",
          { ref: { root: "host", path }, cursor: first },
          { sessionId },
        )
      ).error.code,
      "CONFLICT",
    );
  if (total > 1) {
    const changed = (await page()).result.next;
    const stamp = new Date("2020-01-01T00:00:00Z");
    utimesSync(path, stamp, stamp);
    assert.equal((await page(changed)).error.code, "CONFLICT");
    const replaced = (await page()).result.next;
    renameSync(path, join(rt.root, "original"));
    mkdirSync(path);
    utimesSync(path, stamp, stamp);
    assert.equal((await page(replaced)).error.code, "CONFLICT");
    console.log(
      "PASS cursor invalidated after a change or replacement at the same timestamp",
    );
  }
  console.log(
    JSON.stringify({
      total,
      requests,
      elapsed,
      unique: seen.size,
      status: "PASS",
    }),
  );
} finally {
  await rt.close();
}
