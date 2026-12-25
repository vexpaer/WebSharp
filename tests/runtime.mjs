import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
export const contract = JSON.parse(
  readFileSync(new URL("../contracts/request.schema.json", import.meta.url)),
).properties;
export const uuid = () => crypto.randomUUID();
export async function runtime(extension = "a".repeat(32)) {
  const root = mkdtempSync(join(tmpdir(), "websharp-test-"));
  for (const sub of ["state", "config", "bin", "spool", "apps"])
    mkdirSync(join(root, sub));
  const ext = process.platform === "win32" ? ".exe" : "";
  const bin = (name) => join(root, "bin", name + ext);
  for (const name of [
    "websharp",
    "websharp-host",
    "supervisor",
  ])
    copyFileSync(
      (process.env.WEBSHARP_BIN ?? "target/debug") + "/" + name + ext,
      bin(name),
    );
  const config = {
    ...(process.platform === "win32"
      ? { pipe: "\\\\.\\pipe\\websharp-test-" + uuid() }
      : { socket: join(root, "state", "supervisor.sock") }),
    secret: uuid(),
    origins: ["chrome-extension://" + extension + "/"],
  };
  writeFileSync(join(root, "config/install.json"), JSON.stringify(config));
  const launch = () =>
    spawn(bin("supervisor"), [], {
      windowsHide: true,
      stdio: "inherit",
    });
  let server = launch();
  const hosts = new Set();
  const close = async () => {
    const terminate = async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    };
    await Promise.all([...hosts].map(terminate));
    await terminate(server);
    try {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 25,
        retryDelay: 200,
      });
    } catch {
      /* Ignore transient Windows EBUSY on OS-managed sandbox dirs */
    }
  };
  async function ready() {
    for (let i = 0; i < 50; i++) {
      try {
        execFileSync(bin("websharp"), ["doctor", "--json"], {
          windowsHide: true,
        });
        break;
      } catch {
        await sleep(100);
        if (i === 49) {
          await close();
          throw Error("Doctor failed");
        }
      }
    }
  }
  await ready();
  async function restart() {
    for (const host of hosts) host.kill();
    await new Promise((resolve) => {
      server.once("exit", resolve);
      server.kill();
    });
    server = launch();
    await ready();
  }
  const profile = uuid(),
    token = uuid();
  async function host(credentials = { profile, token }) {
    const child = spawn(bin("websharp-host"), [config.origins[0]], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "inherit"],
    });
    hosts.add(child);
    let buf = Buffer.alloc(0),
      queue = [];
    child.stdout.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4 && buf.length >= buf.readUInt32LE() + 4) {
        const n = buf.readUInt32LE() + 4;
        queue.shift().resolve(JSON.parse(buf.subarray(4, n)));
        buf = buf.subarray(n);
      }
    });
    child.on("exit", () => {
      hosts.delete(child);
      for (const item of queue) item.reject(Error("host exited"));
    });
    const call = (op, params = {}, extra = {}) =>
      new Promise((resolve, reject) => {
        const b = Buffer.from(
          JSON.stringify({
            v: contract.v.const,
            type: "request",
            op,
            params,
            id: uuid(),
            ...extra,
          }),
        );
        const h = Buffer.alloc(4);
        h.writeUInt32LE(b.length);
        queue.push({ resolve, reject });
        child.stdin.write(Buffer.concat([h, b]));
      });
    const hello = await call("hello", {}, credentials);
    if (!hello.ok) throw Error(JSON.stringify(hello));
    return { hello, call, close: () => child.stdin.end() };
  }
  return { root, bin, host, close, config, restart };
}

// Simulate the explicit browser decision in tests that use direct native IPC.
export async function confirmSavedAccess(host,sessionId) {
  const {error}=await host.call("system.snapshot",{},{sessionId});
  if(error?.code!=="IDENTITY_REVIEW_REQUIRED" || !error.review?.full)
    throw Error("Expected review of full access, got "+error?.code);
  const reply=await host.call("grant.review",{choice:"keep"},{sessionId,revision:error.revision});
  if(!reply.ok)throw Error(reply.error.code);
}
