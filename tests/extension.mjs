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
    if (name === "trust")
      assert.ok(await page.getByText("Allow access").isDisabled());
    else
      await page
        .getByText("Runtime disconnected", { exact: false })
        .waitFor({ timeout: 8000 });
    console.log("PASS MV3", name);
  }
} finally {
  await ctx.close();
}
