// Run independently on Windows. This exercises the actual supervisor watchdog.
import { runtime } from "./runtime.mjs";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
const test = await runtime();
try {
  writeFileSync(
    join(test.root, "config", "install.json"),
    JSON.stringify({
      ...test.config,
      autoStart: false,
      idleSleep: true,
      idleSleepMinutes: 1,
    }),
  );
  // A quiet instance should sleep after 60–90 seconds. Counting the ping
  // as work would defer sleep until at least 105 seconds.
  await sleep(45000);
  const host = await test.host();
  const ping = await host.call("admin.ping");
  assert.equal(ping.result.active, false);
  host.close();
  await sleep(51000);
  const result = spawnSync(test.bin("websharp"), ["doctor", "--json"], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 6000,
  });
  assert.equal(JSON.parse(result.stdout).error, "NOT_CONNECTED");
  console.log("PASS management health checks do not reset the idle deadline");
} finally {
  await test.close();
}
