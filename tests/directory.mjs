import { runtime, uuid } from "./runtime.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const rt = await runtime();
try {
  const h = await rt.host(),
    ctx = { origin: "https://workspace.test", doc: uuid() };
  await h.call("grant.approve", { mode: "full" }, ctx);
  const sessionId = (await h.call("session.open", {}, ctx)).result;
  const path = join(rt.root, "directory"),
    total = Number(process.env.FILE_COUNT || 100000);
  mkdirSync(path);
  for (let i = 0; i < total; i++) writeFileSync(join(path, String(i)), "");
  console.log("Created", total);
  let cursor,
    first,
    requests = 0;
  const seen = new Set(),
    start = performance.now();
  do {
    const result = await h.call(
      "fs.list",
      { ref: { path }, limit: 1000, cursor },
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
      (await h.call("fs.list", { ref: { path }, cursor: first }, { sessionId }))
        .error.code,
      "CONFLICT",
    );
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
