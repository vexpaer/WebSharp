import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
export const contract = JSON.parse(
  readFileSync(new URL("../contracts/request.schema.json", import.meta.url)),
).properties;
export const uuid = () => crypto.randomUUID();
export async function runtime(extension = "a".repeat(32)) {
  const root = mkdtempSync(join(tmpdir(), "positron-test-"));
  for (const sub of ["state", "config", "bin", "spool"])
    mkdirSync(join(root, sub));
  const bin = (name) => join(root, "bin", name + ".exe");
  for (const name of [
    "positron",
    "positron-host",
    "supervisor",
    "positron-backend",
  ])
    copyFileSync(
      (process.env.POSITRON_BIN ?? "target/debug") + "/" + name + ".exe",
      bin(name),
    );
  const config = {
    pipe: "\\\\.\\pipe\\positron-test-" + uuid(),
    secret: uuid(),
    origins: ["chrome-extension://" + extension + "/"],
  };
  writeFileSync(join(root, "config/install.json"), JSON.stringify(config));
  // AppContainer cannot load per-user shells (including WindowsApps aliases).
  // Use system tools for the isolated supervisor, leaving the caller's PATH intact.
  const env = { ...process.env };
  if (process.platform === "win32") {
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
    const user = (homedir() + sep).toLowerCase();
    if (pathKey)
      env[pathKey] = env[pathKey]
        .split(delimiter)
        .filter(
          (dir) =>
            !(
              resolve(dir).toLowerCase().startsWith(user) &&
              existsSync(join(dir, "pwsh.exe"))
            ),
        )
        .join(delimiter);
  }
  const launch = () =>
    spawn(bin("supervisor"), [], {
      env,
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
        execFileSync(bin("positron"), ["doctor", "--json"], {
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
    const child = spawn(bin("positron-host"), [config.origins[0]], {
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
