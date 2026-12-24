// Run against a disposable profile and time a second connection during disk work.
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { runtime, uuid, confirmSavedAccess } from "../tests/runtime.mjs";

const rt = await runtime();
try {
  const host = await rt.host(),
    observer = await rt.host();
  const ctx = { origin: "https://directory.test", doc: uuid() };
  for (const [op, params] of [
    ["grant.approve", { mode: "full" }],
    ["grant.sandbox", { sandboxMode: "unsandboxed" }],
  ]) {
    assert.ok((await host.call(op, params, ctx)).ok);
  }
  const sessionId = (await host.call("session.open", {}, ctx)).result;
  await confirmSavedAccess(host, sessionId);
  const path = join(rt.root, "work");
  const ref = { root: "host", path };
  const summary = (values) => {
    const sorted = values
      .sort((a, b) => a - b)
      .map((v) => Number(v.toFixed(2)));
    return {
      medianMs: sorted[Math.floor(sorted.length / 2)],
      maxMs: sorted.at(-1),
    };
  };
  const samples = new Map([
    ["fs.list", []],
    ["fs.remove", []],
  ]);
  for (let i = 0; i < 8; i++) {
    mkdirSync(path);
    for (let j = 0; j < 1000; j++) writeFileSync(join(path, String(j)), "");
    for (const [op, rows] of samples) {
      const start = performance.now();
      const work = host
        .call(
          op,
          op === "fs.list" ? { ref, limit: 1000 } : { ref, recursive: true },
          { sessionId },
        )
        .then((r) => {
          assert.ok(r.ok, r.error?.message);
          if (op === "fs.list") assert.equal(r.result.items.length, 1000);
          return performance.now() - start;
        });
      await delay(2);
      const t = performance.now();
      assert.ok((await observer.call("admin.ping")).ok);
      const ping = performance.now() - t;
      const elapsed = await work;
      if (i) rows.push({ elapsed, ping });
    }
  }
  for (const [op, rows] of samples)
    console.log(
      JSON.stringify({
        op,
        runs: rows.length,
        operation: summary(rows.map((x) => x.elapsed)),
        otherConnection: summary(rows.map((x) => x.ping)),
      }),
    );
} finally {
  await rt.close();
}
