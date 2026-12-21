import { buildCache } from "./build-cache.mjs";
import { studioProfile } from "./studio-profile.mjs";
import { enableTestLoopback } from "./test-network.mjs";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";
import { extension, updateChrome } from "./update-chrome.mjs";

const apps = ["code", "agent", "word", "ppt", "video"];
const site = (name) => `https://${name}.positron.test/`;
const builds = new Map();

function chromiumPath() {
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = join(process.env.LOCALAPPDATA, "ms-playwright");
  const file =
    existsSync(cache) &&
    readdirSync(cache)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
      .map((name) => join(cache, name, "chrome-win64/chrome.exe"))
      .find(existsSync);
  if (!file)
    throw Error(
      "缺少测试浏览器，请先运行 pnpm exec playwright install chromium --no-shell",
    );
  return file;
}

// Only serve the requested Studio bundle. No network listener, certificate
// override or file URL permission. Each application keeps its own origin.
async function watchApp(name) {
  const inputs = [
    "examples/studio/*.*",
    "examples/autoConnect.ts",
    "packages/web-sdk/*.ts",
  ];
  const outputs = ["dist/dev/" + name + ".css", "dist/dev/" + name + ".js"];
  const cache = buildCache(name, inputs, outputs);
  if (!cache.current) console.log("正在构建", name);
  const watcher = await build({
    configFile: false,
    logLevel: "warn",
    resolve: {
      alias: { "@positron/sdk": resolve("packages/web-sdk/index.ts") },
    },
    define: { "process.env.NODE_ENV": '"production"' },
    build: {
      watch: {},
      outDir: "dist/dev",
      emptyOutDir: false,
      minify: false,
      lib: {
        entry: "examples/studio/" + name + ".tsx",
        name: "PositronStudio",
        formats: ["iife"],
        fileName: () => name + ".js",
        cssFileName: name,
      },
    },
  });
  const state = { watcher, pending: Promise.withResolvers() };
  if (cache.current) state.pending.resolve();
  watcher.on("event", (event) => {
    if (event.code === "ERROR") state.pending.resolve(event.error);
    if (event.code === "BUNDLE_END") {
      buildCache(name, inputs, outputs).record();
      state.pending.resolve();
      console.log(name, "已更新。保存工作后按 F5 可重新加载。");
    }
  });
  watcher.on("change", () => {
    state.pending = Promise.withResolvers();
  });
  return state;
}
async function serve(route) {
  const url = new URL(route.request().url());
  const name = apps.find((app) => site(app) === url.origin + "/");
  if (!name) return route.abort();
  const target = apps.find((app) => url.pathname === "/" + app + ".html");
  if (target)
    return route.fulfill({
      contentType: "text/html",
      body: '<script>location.replace("' + site(target) + '")</script>',
    });
  if (url.pathname === "/") {
    if (!builds.has(name)) builds.set(name, watchApp(name));
    const state = await builds.get(name);
    const error = await state.pending.promise;
    if (error)
      return route.fulfill({
        status: 500,
        contentType: "text/plain; charset=utf-8",
        body: error.message,
      });
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Positron · ${name}</title><link rel="stylesheet" href="/${name}.css"><body><div id="root"></div><script src="/${name}.js"></script></body></html>`,
    });
  }
  if (!["/" + name + ".css", "/" + name + ".js"].includes(url.pathname))
    return route.fulfill({ status: 404 });
  return route.fulfill({ path: resolve("dist/dev", url.pathname.slice(1)) });
}

async function openStudio(ctx, name) {
  const existing = ctx.pages().find((p) => p.url() === site(name));
  if (existing) return existing.bringToFront();
  const page =
    ctx.pages().find((p) => p.url() === "about:blank") ?? (await ctx.newPage());
  await page.goto(site(name), { timeout: 60000 });
  try {
    await page
      .locator(".connect i")
      .waitFor({ state: "attached", timeout: 10000 });
    console.log(name, "已连接");
  } catch {
    if (!page.isClosed())
      console.log("此应用未连接，请在扩展中确认是否已阻止该网站。");
  }
}

async function launch() {
  const executablePath = chromiumPath();
  await updateChrome();
  const ctx = await chromium.launchPersistentContext(studioProfile(extension), {
    executablePath,
    headless: false,
    locale: "zh-CN",
    viewport: null,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--load-extension=" + extension],
  });
  try {
    const isExtension = (worker) =>
      /^chrome-extension:\/\/[a-p]{32}\/worker\.js$/.test(worker.url());
    const worker =
      ctx.serviceWorkers().find(isExtension) ??
      (await ctx.waitForEvent("serviceworker", {
        predicate: isExtension,
        timeout: 10000,
      }));
    const page = ctx.pages()[0];
    await page.goto(worker.url().replace("worker.js", "popup.html"));
    await page
      .getByText(/运行时已连接|Runtime connected/)
      .waitFor({ timeout: 10000 });
    await enableTestLoopback(page, apps.map(site));
    await page.goto("about:blank");
    await ctx.route("https://*.positron.test/**", serve);
    return {
      ctx,
      dashboard: worker.url().replace("worker.js", "dashboard.html"),
    };
  } catch (e) {
    await ctx.close();
    throw Error("扩展或本机服务未就绪。" + e.message);
  }
}

console.log("Positron  ·  本机测试");
console.log("[1] 代码   [2] Agent   [3] 文稿   [4] 演示   [5] 剪辑");
console.log("[P] 权限管理中心   [Q] 关闭测试窗口并退出");
const { ctx, dashboard } = await launch().catch((error) => {
  // Native installers already print their own actionable error.
  if (typeof error.status === "number") {
    console.error(
      "如果旧测试窗口仍在使用，请先保存，在原启动器按 Q 退出，再运行「快速启动」。",
    );
  } else {
    console.error(error.message);
  }
  process.exit(1);
});
ctx.on("close", () => process.stdin.push(null));
try {
  await openStudio(ctx, "code");
  process.stdin.setRawMode?.(true);
  process.stdin.setEncoding("utf8");
  for await (const input of process.stdin) {
    const key = input.trim().toLowerCase();
    if (key === "q" || key === "\x03") break;
    if (key === "p") {
      let target = dashboard + "#Permissions";
      for (const page of ctx.pages()) {
        if (
          apps.some((name) => site(name) === page.url()) &&
          (await page.evaluate(() => !document.hidden).catch(() => false))
        ) {
          target += "/" + encodeURIComponent(new URL(page.url()).origin);
          break;
        }
      }
      const existing = ctx.pages().find((page) => page.url() === target);
      if (existing) await existing.bringToFront();
      else await (await ctx.newPage()).goto(target);
    }
    if (apps[key - 1]) await openStudio(ctx, apps[key - 1]);
  }
} finally {
  await ctx.close();
  for (const app of builds.values()) await (await app).watcher.close();
}
