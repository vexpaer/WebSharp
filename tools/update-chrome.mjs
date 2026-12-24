import { buildCache } from "./build-cache.mjs";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import JSZip from "jszip";

const home = join(process.env.LOCALAPPDATA, "WebSharp");
export const extension = join(home, "extensions/Chrome");
const run = (file, ...args) =>
  execFileSync(file, args, { windowsHide: true, stdio: "inherit" });

function buildRuntime() {
  process.env.CARGO_PROFILE_DEV_DEBUG = "0";
  const tools = resolve("target/dev-tools");
  const cargo = join(tools, "cargo/bin/cargo.exe");
  if (!existsSync(cargo))
    return run("cargo", "build", "--workspace", "--locked");
  execFileSync(cargo, ["build", "--workspace", "--locked"], {
    windowsHide: true,
    stdio: "inherit",
    env: {
      ...process.env,
      RUSTUP_HOME: join(tools, "rustup"),
      CARGO_HOME: join(tools, "cargo"),
      RUSTUP_TOOLCHAIN: "1.96.0-x86_64-pc-windows-gnu",
      PATH: join(tools, "cargo/bin") + ";" + process.env.PATH,
    },
  });
}

export async function updateChrome({ check = false } = {}) {
  console.log("正在同步本机运行时和 Chrome 扩展…");
  buildRuntime();
  const output = resolve("dist/dev/UpdateChrome.exe");
  const cache = buildCache(
    "update",
    [
      "packages/extension/*",
      "packages/web-sdk/site.ts",
      "contracts/*.json",
      "packages/ui/*",
      "installer/*.*",
      "tools/UpdateChrome.cs",
      "target/debug/websharp.exe",
      "target/debug/websharp-host.exe",
      "target/debug/supervisor.exe",
    ],
    [output],
  );
  if (!cache.current) {
    await packageUpdate();
    cache.record();
  }
  if (!check) run(output);
}

async function packageUpdate() {
  const { buildExtensions } = await import("../installer/extensions.mjs");
  await buildExtensions();
  const zip = new JSZip();
  for (const name of [
    "websharp",
    "websharp-host",
    "supervisor",
  ])
    zip.file(
      "bin/" + name + ".exe",
      readFileSync("target/debug/" + name + ".exe"),
    );
  for (const name of ["browser-keys.json", "Start.ps1", "Uninstall.ps1"])
    zip.file(name, readFileSync("installer/" + name));
  for (const folder of ["extension", "firefox"])
    for (const name of readdirSync("dist/" + folder))
      zip.file(
        folder + "/" + name,
        readFileSync("dist/" + folder + "/" + name),
      );
  mkdirSync("dist/dev", { recursive: true });
  writeFileSync(
    "dist/dev/update.zip",
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  run(
    join(process.env.WINDIR, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    "/nologo",
    "/platform:x64",
    "/codepage:65001",
    "/target:exe",
    "/out:" + resolve("dist/dev/UpdateChrome.exe"),
    "/resource:" + resolve("dist/dev/update.zip") + ",payload",
    "/r:System.IO.Compression.dll",
    "/r:System.Web.Extensions.dll",
    resolve("tools/UpdateChrome.cs"),
    resolve("installer/Runtime.cs"),
  );
}
