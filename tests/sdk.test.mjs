import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect } from "../packages/web-sdk/dist/index.js";
test("SSR imports and rejects discovery outside a supported browser document", async () => {
  await assert.rejects(connect(), (e) => e.code === "NOT_CONNECTED");
});
test("public protocol has no management methods", () => {
  const methods = JSON.parse(readFileSync("contracts/request.schema.json"))
    .properties.op.enum;
  const worker = readFileSync("dist/extension/worker.js", "utf8");
  assert.ok(worker.includes(methods.join(" ")));
  assert.ok(
    methods.every((o) => !o.startsWith("admin.") && !o.startsWith("grant.")),
  );
});
test("automatic bridge is top-level only on HTTPS and local files", () => {
  const manifest = JSON.parse(readFileSync("dist/extension/manifest.json"));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ["https://*/*", "file:///*"]);
  assert.deepEqual(manifest.content_scripts, [
    {
      matches: manifest.host_permissions,
      js: ["bridge.js"],
      all_frames: false,
      run_at: "document_start",
    },
  ]);
});
test("compute threshold is inclusive and does not override acceptance status", async () => {
  const { compare } = await import("../benchmarks/targets.mjs");
  for (const [throughput, expected] of [
    [89.99, false],
    [90, true],
    [98, true],
  ]) {
    const row = {
      directSamples: [{ throughput: 100 }],
      positronSamples: [{ throughput }],
      monitoredSamples: [{ throughput }],
      status: "INCONCLUSIVE",
    };
    compare(row);
    assert.equal(row.observedAtOrAboveTarget, expected);
    assert.equal(row.monitoredAtOrAboveTarget, expected);
    assert.equal(row.status, "INCONCLUSIVE");
  }
});
