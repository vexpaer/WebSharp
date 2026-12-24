// A persistent development profile per checkout. Smoke tests always use a disposable profile.
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { enableTestLoopback } from "./test-network.mjs";
import { extension, updateChrome } from "./update-chrome.mjs";
import "./sync-release.mjs";

const check = process.argv.includes("--check");
const cache = join(process.env.LOCALAPPDATA, "ms-playwright");
function browserPath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  if (existsSync(cache)) {
    for (const folder of readdirSync(cache)
      .filter((s) => /^chromium-\d+$/.test(s))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      for (const dir of ["chrome-win64", "chrome-win"]) {
        const path = join(cache, folder, dir, "chrome.exe");
        if (existsSync(path)) return path;
      }
    }
  }
  throw Error(
    "请先运行 corepack pnpm exec playwright install chromium --no-shell",
  );
}

// Local developer preferences stay outside the extension and the repository.
async function startPage() {
  const config = "quick-start.local.json";
  if (!existsSync(config)) {
    await import("../examples/minimal-single-html/build.mjs");
    return;
  }
  const {
    root = ".",
    page,
    buildScript,
  } = JSON.parse(readFileSync(config, "utf8"));
  const entry = resolve(root, page);
  if (buildScript) {
    if (!/^[a-z0-9][a-z0-9:._-]*$/i.test(buildScript))
      throw Error("无效的项目构建脚本");
    execFileSync(process.execPath, ["--run", buildScript], {
      cwd: root,
      windowsHide: true,
      stdio: "inherit",
    });
  }
  if (!existsSync(entry)) throw Error("找不到启动页 " + entry);
  return pathToFileURL(entry).href;
}

const executablePath = browserPath();
await updateChrome({ check });
const entry = await startPage();
const folder = check ? resolve("dist/extension") : extension;
const profile = check
  ? ""
  : join(
      process.env.LOCALAPPDATA,
      "WebSharp-Dev",
      createHash("sha256")
        .update(resolve(".").toLowerCase())
        .digest("hex")
        .slice(0, 16),
      "Chromium",
    );
const context = await chromium.launchPersistentContext(profile, {
  executablePath,
  headless: check,
  ignoreDefaultArgs: ["--disable-extensions"],
  args: ["--load-extension=" + folder],
});
try {
  const isWorker = (w) => w.url().startsWith("chrome-extension://");
  const worker =
    context.serviceWorkers().find(isWorker) ??
    (await context.waitForEvent("serviceworker", {
      predicate: isWorker,
      timeout: 10000,
    }));
  const version = await worker.evaluate(
    () => chrome.runtime.getManifest().version,
  );
  const page = context.pages()[0] ?? (await context.newPage());
  if (entry) {
    await page.goto(entry);
  } else {
    const origin = "https://starter.websharp.test";
    await enableTestLoopback(page, [origin]);
    await context.route(origin + "/**", (route) =>
      route.request().url() === origin + "/"
        ? route.fulfill({
            path: resolve("examples/minimal-single-html/dist/app.html"),
            contentType: "text/html; charset=utf-8",
          })
        : route.fulfill({ status: 404 }),
    );
    await page.goto(origin);
    await page.locator("#editor").waitFor();
  }
  console.log("Web# ·", version, page.url());
  if (!check) {
    console.log("使用独立开发配置。关闭浏览器即可退出，已记住的权限会保留。");
    await once(context, "close");
  }
} finally {
  await context.close();
}
