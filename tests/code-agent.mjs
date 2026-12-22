import { chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdirSync } from "node:fs";
const browser = await chromium.launch(
  process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: "chromium" },
);
const errors = [];
mkdirSync("dist/qa", { recursive: true });
async function page(name) {
  const p = await browser.newPage({ viewport: { width: 1360, height: 850 } });
  p.setDefaultTimeout(5000);
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack);
  });
  p.on("dialog", (d) => d.accept());
  await p.goto(
    pathToFileURL(resolve("release/Positron-Studio/" + name + ".html")).href,
  );
  return p;
}
const button = (p, name) =>
  p.getByRole("button", { name, exact: true }).first().click();
try {
  const p = await page("code");
  await p.locator(".cm-content").waitFor();
  await p.screenshot({ path: "dist/qa/code.png" });
  await button(p, "运行预览");
  await p
    .frameLocator("iframe")
    .getByText("移动平均", { exact: false })
    .waitFor();
  await button(p, "关闭面板");
  await p.locator(".cm-content").click();
  await p.keyboard.press("Control+Home");
  await p.keyboard.insertText("// saved");
  await p.locator("footer").getByText("未保存", { exact: false }).waitFor();
  await button(p, "series.json");
  await p.locator(".docTabs .activeDoc").getByText("series.json").waitFor();
  await p
    .locator(".docTabs button")
    .filter({ hasText: "moving-average" })
    .click();
  assert((await p.locator(".cm-content").innerText()).includes("saved"));
  await p.keyboard.press("Control+z");
  assert(!(await p.locator(".cm-content").innerText()).includes("saved"));
  await p.keyboard.press("Control+f");
  await p.locator(".cm-search").waitFor();
  await p.keyboard.press("Escape");
  await p.keyboard.press("Control+p");
  await p.locator("dialog input").fill("切换主题");
  await p.keyboard.press("Enter");
  await p.locator(".day").waitFor();
  await p.evaluate(() => {
    window.saved = "";
    window.showOpenFilePicker = async () => [
      {
        name: "input.js",
        getFile: async () =>
          new File([window.saved || "let fixture = 3;\r\n"], "input.js", {
            lastModified: 10,
          }),
        createWritable: async () => ({
          write: async (b) => (window.saved = await b.text()),
          close: async () => {},
        }),
      },
    ];
  });
  await button(p, "打开文件");
  await p
    .locator(".cm-content")
    .getByText("fixture", { exact: false })
    .first()
    .waitFor();
  await p.keyboard.press("Control+Home");
  await p.keyboard.insertText("// demo");
  await p.keyboard.press("Control+s");
  await p.waitForFunction(() => window.saved.startsWith("// demolet fixture"));
  await p.close();
  console.log(
    "PASS editor preview, tabs, undo, search, palette, file writeback",
  );
  const a = await page("agent");
  const field = a.locator(".composer textarea");
  let calls = 0;
  await a.route("http://127.0.0.1:34567/**", async (r) => {
    if (r.request().url().endsWith("/v1/models"))
      return r.fulfill({
        json: { data: [{ id: "demo", context_window: 8000 }, { id: "other" }] },
      });
    calls++;
    assert(r.request().url().endsWith("/v1/chat/completions"));
    const req = r.request().postDataJSON();
    assert(req.messages[0].content.includes("goal test"));
    await r.fulfill({
      json: {
        choices: [{ message: { content: "answer-" + calls } }],
        usage: { total_tokens: 424 },
      },
    });
  });
  await button(a, "模型设置");
  await a.locator("dialog input").first().fill("http://127.0.0.1:34567");
  await button(a, "获取上游模型");
  await a.locator("select").waitFor();
  await button(a, "完成");
  const send = async (text) => {
    await field.fill(text);
    await field.press("Enter");
  };
  await field.fill("/");
  await a.locator(".commandBox").waitFor();
  await a.screenshot({ path: "dist/qa/slash.png" });
  await field.press("ArrowDown");
  await field.press("Enter");
  assert.equal(await field.inputValue(), "/swarm ");
  await send("/goal goal test");
  await a.locator(".goal").waitFor();
  await send("hello");
  await a.getByText("answer-1", { exact: true }).waitFor();
  await a.locator(".meter").hover();
  assert.match(await a.locator("[role=tooltip]").innerText(), /424/);
  await send("/swarm compare");
  await a.getByText("answer-5", { exact: true }).waitFor();
  await send("/compact");
  await a.getByText("上下文摘要", { exact: true }).waitFor();
  assert.equal(calls, 6);
  await button(a, "新对话");
  await a.locator(".welcome").waitFor();
  for (let i = 0; i < 3; i++) {
    await button(a, "历史对话");
    await button(a, "删除对话");
    await a.locator(".pane").waitFor({ state: "hidden" });
    await field.waitFor();
  }
  await a.locator(".welcome").waitFor();
  await a.waitForTimeout(500);
  await a.reload();
  await field.waitFor();
  assert.equal(await a.locator(".welcome").count(), 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS models, context usage, command menu, goal, swarm, compact, new and delete through last conversation",
  );
} finally {
  await browser.close();
}
