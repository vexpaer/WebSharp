import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const extension = resolve("dist/extension");
const ctx = await chromium.launchPersistentContext("", {
  channel: "chromium",
  locale: "en-US",
  headless: true,
  ignoreDefaultArgs: ["--disable-extensions"],
  args: ["--load-extension=" + extension],
});
try {
  const [worker] = ctx.serviceWorkers().length
    ? ctx.serviceWorkers()
    : [await ctx.waitForEvent("serviceworker", { timeout: 10000 })];
  const url =
    new URL(worker.url()).origin === "null"
      ? worker.url().replace("worker.js", "")
      : new URL(worker.url()).origin + "/";
  const page = await ctx.newPage();
  for (const name of ["popup", "dashboard", "trust"]) {
    await page.goto(url + name + ".html");
    await page.locator("h1").waitFor({ timeout: 5000 });
    if (name === "trust") assert.equal(await page.locator("button").count(), 0);
    else
      await page
        .getByText("Runtime disconnected", { exact: false })
        .waitFor({ timeout: 8000 });
    console.log("PASS MV3", name);
  }
  await page.goto(url + "dashboard.html#Overview");
  await page.getByRole("button", { name: "Edit layout" }).click();
  await page.locator('[data-widget="status"] [title="Full width"]').click();
  await page.locator('[data-widget="activity"] [title="Hide module"]').click();
  await page.waitForFunction(async () => {
    const {overviewLayout} = await chrome.storage.local.get("overviewLayout");
    return overviewLayout?.length === 3 && overviewLayout[0].wide;
  });
  await page.reload();
  await page.locator('[data-widget="status"][data-wide="true"]').waitFor();
  assert.equal(await page.locator('[data-widget="activity"]').count(), 0);
  assert.equal((await page.evaluate(() => chrome.storage.local.get("popupLayout"))).popupLayout, undefined);
  await page.goto(url + "popup.html");
  await page.getByTitle("Popup settings").click();
  await page.getByRole("slider", { name: /Popup background opacity/ }).fill("42");
  await page.waitForFunction(() => document.querySelector(".ws-popup-shell").style.getPropertyValue("--popup-alpha") === "0.42");
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".ws-popup-shell")?.style.getPropertyValue("--popup-alpha") === "0.42");
  console.log("PASS independent overview layout and popup opacity persistence");

  // Exercise the Windows WebView2 UI with independently versioned runtime,
  // EXE and release metadata, including an unavailable network.
  const manager = await ctx.newPage();
  await manager.addInitScript(() => {
    const state = {
      platform: "windows", installed: true, version: "0.1.9", bundledVersion: "0.1.10",
      langPref: "zh", browsers: [
        ["Chrome", "not_installed", "", "missing", false],
        ["Edge", "ok", "0.1.9", "connected", false],
        ["Firefox", "reload_needed", "0.1.8", "mismatch", true],
        ["Opera", "ok", "0.1.9", "disconnected", false],
        ["Chromium", "disabled", "0.1.9", "disconnected", false],
      ].map(([id, extStatus, extVersion, connection, canReload]) => ({
        id, name: id, extStatus, extVersion, connection, canReload,
        dataConnected: id === "Edge", controlConnected: canReload,
        targetVersion: "0.1.9", detected: true, bridged: true,
      })),
    };
    window.fixture = state;
    window.release = "0.1.10";
    window.calls = [];
    window.chrome.webview = {
      addEventListener() {},
      postMessage({ id, action }) {
        window.calls.push(action);
        const reply = action === "checkUpdate"
          ? { ok: !!window.release, latestVersion: window.release }
          : { ok: true, state };
        queueMicrotask(() => window.__websharpReceive(structuredClone({ type: "reply", id, ...reply })));
      },
    };
  });
  await manager.goto(pathToFileURL(resolve("installer/manager-ui.html")).href);
  await manager.locator('[data-tab="browsers"]').click();
  assert.deepEqual(await manager.locator(".browser-row .pill").allTextContents(),
    ["未安装", "已连接", "版本不一致", "已安装，未连接", "已安装，未连接"]);
  const colors = await manager.locator(".browser-row").evaluateAll(
    rows => rows.map(r => getComputedStyle(r).backgroundColor),
  );
  assert.equal(colors[0], colors[3]);
  assert.equal(new Set(colors).size, 3);
  const edge = manager.locator(".browser-row").filter({hasText:"Edge"});
  assert.equal(await edge.locator("[data-reload]").count(), 0);
  await edge.locator("[data-scan]").click();
  await edge.locator("[data-more]").click();
  await edge.getByText(/数据通道已连接/).waitFor();
  assert.equal(await manager.locator("[data-reload=Firefox]").textContent(),"重载更新");
  assert.equal(await manager.locator("[data-extensions=Chromium]").textContent(),"去启用");
  assert.equal(await manager.locator("[data-local=Chrome]").textContent(),"离线加载");
  await manager.evaluate(() => {
    const b = window.fixture.browsers[1];
    b.canReload = b.controlConnected = true;
    window.__websharpReceive({type:"state",state:{browsers:window.fixture.browsers}});
  });
  await edge.locator("[data-reload]").click();
  assert.ok(await manager.evaluate(() => window.calls.includes("reloadBrowser")));
  await manager.evaluate(() => {
    const b = window.fixture.browsers[1];
    b.bridged = false;
    window.__websharpReceive({type:"state",state:{browsers:window.fixture.browsers}});
  });
  assert.equal(await edge.locator(".pill").textContent(),"已连接");
  assert.equal(await edge.locator("[data-reload]").count(),0);
  await manager.locator('[data-tab="settings"]').click();
  await manager.getByText("已是最新版", { exact: true }).waitFor();
  assert.equal(await manager.evaluate(() => window.calls.filter(c => c === "checkUpdate").length), 1);
  for (const [version, message] of [
    ["0.1.9", "当前版本高于最新发布版"],
    ["0.1.11", "发现新版本"],
    [null, "检查失败"],
    ["bad-version", "检查失败"],
    ["0.1.10", "已是最新版"],
  ]) {
    await manager.evaluate(v => { window.release = v; }, version);
    await manager.locator("#actCheckManager").click();
    await manager.locator("#managerRelease").filter({ hasText: message }).waitFor();
    assert.equal(await manager.locator("#actGetManager").count(), version === "0.1.11" ? 1 : 0);
  }
  console.log("PASS Windows browser states, colors and EXE check independent of Runtime");
} finally {
  await ctx.close();
}
