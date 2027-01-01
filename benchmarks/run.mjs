import { compare } from "./targets.mjs";
import { runtime, uuid, confirmSavedAccess } from "../tests/runtime.mjs";
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
const rt = await runtime();
try {
  const h = await rt.host(),
    admin = await rt.host(),
    app = { origin: "https://benchmark.test", doc: uuid() };
  const check = (r) => {
    if (!r.ok) throw Error(JSON.stringify(r));
    return r.result;
  };
  check(await admin.call("grant.approve", { mode: "full" }, app));
  const sessionId = check(await h.call("session.open", {}, app));
  await confirmSavedAccess(h,sessionId);
  const call = async (op, p) => check(await h.call(op, p, { sessionId }));
  const sample = await call("system.snapshot");
  const machine = {
    os: os.release(),
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    memory: os.totalmem(),
    gpu: sample.gpu,
  };
  const report = {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    machine,
    versions: {
      node: process.version,
      rust: execFileSync("rustc", ["-V"]).toString().trim(),
      runtime: "0.1.13",
    },
    workload:
      "Native Host session.info round trip (local pipe and Node caller)",
    parameters: { warmup: 20 },
    units: "ms",
    sampleCount: 1000,
    directSamples: [],
    websharpSamples: [],
    failures: [],
    status: "INCONCLUSIVE",
    reason:
      "No Chrome transport in this measurement. Short numerical runs do not demonstrate sustained performance.",
    reproduceCommand: "pnpm benchmark",
    matrix: [],
  };
  for (let i = -20; i < 1000; i++) {
    const start = performance.now();
    await call("session.info", {});
    if (i >= 0)
      report.websharpSamples.push(+(performance.now() - start).toFixed(4));
  }
  const sorted = report.websharpSamples.toSorted((a, b) => a - b);
  report.P50 = sorted[499];
  report.P95 = sorted[949];
  console.log(machine, report.P50, report.P95);
  mkdirSync("reports", { recursive: true });
  const save = () =>
    writeFileSync(
      "reports/benchmark.json",
      JSON.stringify(report, null, 2) + "\n",
    );
  save();
  if (process.env.RPC_ONLY) returnEarly();
  else
    for (const device of ["cpu", "cuda"]) {
      const args = [
        resolve("benchmarks/matrix.py"),
        device,
        process.env.SECONDS_PER_RUN || "4",
      ];
      const row = {
        device,
        units: "2048x2048 FP32 matrix products/s",
        directSamples: [],
        websharpSamples: [],
        monitoredSamples: [],
        status: "INCONCLUSIVE",
      };
      report.matrix.push(row);
      try {
        for (const mode of [
          "directSamples",
          "websharpSamples",
          "monitoredSamples",
        ]) {
          let data;
          if (mode === "directSamples")
            data = JSON.parse(
              execFileSync("python", args, {
                windowsHide: true,
                encoding: "utf8",
              }),
            );
          else {
            const { id } = await call("process.spawn", {
              executable: "python",
              args,
              cwd: process.cwd(),
            });
            let info,
              last = 0;
            do {
              await sleep(100);
              if (mode === "monitoredSamples" && Date.now() - last > 1000) {
                await call("system.snapshot");
                last = Date.now();
              }
              info = await call("job.get", { id });
            } while (info.state === "running");
            if (info.exitCode !== 0) throw Error("matrix workload failed");
            data = JSON.parse(
              readFileSync(join(rt.root, "spool", id + ".stdout.0"), "utf8"),
            );
          }
          console.log(mode, data);
          row[mode].push(data);
          save();
        }
        compare(row);
      } catch {
        row.status = "UNVERIFIED";
        report.failures.push(device);
      }
      save();
    }
} finally {
  await rt.close();
}
function returnEarly() {
  console.log("RPC only");
}
