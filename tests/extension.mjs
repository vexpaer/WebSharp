import { chromium } from "playwright";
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
} finally {
  await ctx.close();
}
