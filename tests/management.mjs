import { runtime, uuid } from "./runtime.mjs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const rt = await runtime();
try {
  const cli = () =>
    spawnSync(rt.bin("positron"), ["shutdown", "--json"], {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
    });
  const h = await rt.host(),
    ctx = { origin: "https://shutdown.test", doc: uuid() };
  assert.ok((await h.call("grant.approve", { mode: "full" }, ctx)).ok);
  const sessionId = (await h.call("session.open", {}, ctx)).result;
  const busy = cli();
  assert.equal(busy.status, 1);
  assert.equal(JSON.parse(busy.stdout).error, "BUSY");
  assert.ok((await h.call("session.close", {}, { sessionId })).ok);
  assert.equal(cli().status, 0);
  console.log(
    "PASS shutdown blocked with active session, accepted after close",
  );
} finally {
  await rt.close();
}
