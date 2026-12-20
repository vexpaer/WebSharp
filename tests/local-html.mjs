import { chromium } from "playwright";
import { runtime, uuid } from "./runtime.mjs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const rt = await runtime();
let ctx,
  stop = false,
  pump;
try {
  const ext = join(rt.root, "extension");
  cpSync("dist/extension", ext, { recursive: true });
  // The disposable profile has no toolbar click. Grant only the test copy
  // file injection access; production relies on the user's activeTab click.
  const file = join(ext, "manifest.json"),
    manifest = JSON.parse(readFileSync(file));
  manifest.host_permissions = ["file:///*"];
  manifest.optional_host_permissions = ["https://*/*"];
  writeFileSync(file, JSON.stringify(manifest));
  ctx = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--load-extension=" + ext],
  });
  ctx.setDefaultTimeout(8000);
  const worker =
    ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  // Route only native port discovery to isolated real processes, without
  // registering a host in the interactive user's Windows profile.
  await worker.evaluate(() => {
    self.queue = [];
    self.callbacks = new Map();
    chrome.runtime.connectNative = () => {
      const key = crypto.randomUUID();
      return {
        onMessage: { addListener: (fn) => callbacks.set(key, fn) },
        onDisconnect: { addListener() {} },
        postMessage: (q) => queue.push({ key, q }),
        disconnect: () => {
          callbacks.delete(key);
          queue.push({ key });
        },
      };
    };
  });
  const hosts = new Map();
  pump = (async () => {
    while (!stop) {
      const requests = await worker.evaluate(() => queue.splice(0));
      for (const { key, q } of requests) {
        if (!q) {
          hosts.get(key)?.close();
          hosts.delete(key);
          continue;
        }
        let reply;
        if (q.op === "hello") {
          hosts.set(key, await rt.host());
          reply = { id: q.id, ok: true, result: { major: 1 } };
        } else reply = await hosts.get(key).call(q.op, q.params, q);
        await worker.evaluate(({ key, reply }) => callbacks.get(key)?.(reply), {
          key,
          reply,
        });
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  })();
  const ui = await ctx.newPage();
  await ui.goto(worker.url().replace("worker.js", "dashboard.html"));
  const app = await ctx.newPage();
  const pageFile = join(rt.root, "示例 agent.html");
  cpSync(resolve("release/Positron-Studio/agent.html"), pageFile);
  const origin = pathToFileURL(pageFile).href;
  await app.goto(origin);
  const tabId = await worker.evaluate(
    async () =>
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id,
  );
  const popup = ctx.waitForEvent("page");
  const begin = await ui.evaluate((m) => chrome.runtime.sendMessage(m), {
    op: "begin",
    origin,
    tabId,
  });
  assert.equal(begin.ok, true, JSON.stringify(begin));
  const trust = await popup;
  await trust.getByRole("button", { name: /Full access/ }).click();
  assert.equal(await trust.locator("input[type=checkbox]").count(), 0);
  await trust.getByRole("button", { name: "Allow access" }).click();
  if (!trust.isClosed()) await trust.waitForEvent("close");
  const admin = await rt.host();
  const grant = (await admin.call("admin.status")).result.grants.find(
    (x) => x.origin === origin,
  );
  assert(grant && !grant.remember);
  for (const invalid of [
    origin,
    "file://server/share/page.html",
    "file:///C:/a.txt",
    "http://example.test",
    "null",
  ]) {
    assert.equal(
      (
        await admin.call(
          "grant.approve",
          { mode: "full", remember: invalid === origin },
          { origin: invalid, doc: uuid() },
        )
      ).ok,
      false,
    );
  }
  for (const other of [
    { origin, doc: uuid() },
    { origin: origin.replace("agent", "other"), doc: grant.doc },
  ])
    assert.equal(
      (await admin.call("session.open", {}, other)).error.code,
      "AUTH_REQUIRED",
    );
  await app.getByRole("button", { name: "本地连接", exact: true }).click();
  await app.getByRole("button", { name: "连接 Positron", exact: true }).click();
  await app.getByText("已连接", { exact: true }).waitFor();
  console.log(
    "PASS standalone Agent + extension approval, isolated file and document grants",
  );
  // Use the existing session to exercise the data channel via the Agent UI.
  await app.locator("textarea").fill("/run Write-Output LocalHtmlTest");
  await app.getByRole("button", { name: "发送", exact: true }).click();
  await app.getByRole("button", { name: "允许本次", exact: true }).click();
  await app
    .locator(".tool pre")
    .filter({ hasText: /LocalHtmlTest\s+exit 0/ })
    .waitFor({ state: "attached" });
  await app.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
  const output = join(rt.root, "本地文件.txt");
  const data = await app.evaluate(async (path) => {
    const session = await Positron.connect();
    const writer = (
      await session.fs.write({ path }, { mode: "create" })
    ).getWriter();
    await writer.write(new TextEncoder().encode("Local HTML · 读写"));
    await writer.close();
    return new Response(await session.fs.read({ path })).text();
  }, output);
  assert.equal(data, "Local HTML · 读写");
  assert.equal(readFileSync(output, "utf8"), data);
  await app.reload();
  await worker.evaluate(
    (tabId) =>
      chrome.scripting.executeScript({
        target: { tabId },
        files: ["bridge.js"],
      }),
    tabId,
  );
  await app.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
  assert.equal(
    await app.evaluate(() => Positron.connect().catch((e) => e.code)),
    "AUTH_REQUIRED",
  );
  console.log("PASS file:// output stream and reload requires fresh approval");
} finally {
  stop = true;
  await pump;
  await ctx?.close();
  await rt.close();
}
