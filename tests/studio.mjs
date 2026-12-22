import { chromium } from "playwright";
import { resolve } from "node:path";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import assert from "node:assert/strict";
const browser = await chromium.launch(
  process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: "chromium" },
);
const errors = [];
const dir = resolve("dist/qa");
mkdirSync(dir, { recursive: true });
async function open(name) {
  const p = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  p.setDefaultTimeout(6500);
  p.on("pageerror", (e) => {
    console.log(e.message);
    errors.push(e.message);
  });
  p.on("dialog", (d) => d.accept());
  if (name === "ppt")
    await p.addInitScript(() => {
      window.showOpenFilePicker = undefined;
      window.showSaveFilePicker = undefined;
    });
  await p.goto(
    pathToFileURL(
      resolve(process.env.STUDIO_DIR || "dist/examples", name + ".html"),
    ).href,
  );
  await p.locator(".top").waitFor();
  await p.waitForTimeout(550);
  return p;
}
const click = (p, name) =>
  p.getByRole("button", { name, exact: true }).first().click();
async function download(p, name, save) {
  const [d] = await Promise.all([
    p.waitForEvent("download", { timeout: 36000 }),
    click(p, name),
  ]);
  const path = resolve(dir, save || d.suggestedFilename());
  await d.saveAs(path);
  return path;
}
async function upload(p, name, file) {
  const [el] = await Promise.all([
    p.waitForEvent("filechooser"),
    click(p, name),
  ]);
  await el.setFiles(file);
  await p.waitForTimeout(900);
}
async function word() {
  const p = await open("word");
  await p.locator(".tiptap").click();
  await p.keyboard.press("Control+End");
  await click(p, "粗体");
  await p.keyboard.insertText("Positron Writer");
  await click(p, "插入表格");
  await click(p, "加行");
  assert.equal(await p.locator(".tiptap tr").count(), 4);
  await click(p, "导出");
  const path = await download(p, "DOCX", "word.docx");
  const zip = await JSZip.loadAsync(readFileSync(path)),
    xml = await zip.file("word/document.xml").async("string");
  assert(xml.includes("Positron Writer") && xml.includes("w:tbl"));
  await click(p, "文件");
  await click(p, "新建空白项目");
  await click(p, "文件");
  await upload(p, "打开文件…", path);
  assert.match(await p.locator(".tiptap").innerText(), /Positron Writer/);
  await click(p, "查找和替换");
  await p.getByPlaceholder("查找").fill("Writer");
  await p.getByPlaceholder("替换为").fill("Document");
  await click(p, "全部替换");
  await p.waitForTimeout(650);
  await p.reload();
  await p.getByText("Positron Document").first().waitFor();
  await p.close();
  console.log(
    "PASS Word editing, table, DOCX roundtrip, replacement, persistence",
  );
}
async function ppt() {
  const p = await open("ppt");
  await click(p, "新幻灯片");
  await click(p, "文本");
  await p.locator(".board textarea").fill("Slide roundtrip");
  await p.keyboard.press("Escape");
  await click(p, "矩形");
  await click(p, "复制对象");
  await click(p, "删除对象");
  await p.locator(".notes").fill("speaker note");
  const [save] = await Promise.all([
    p.waitForEvent("download"),
    p.keyboard.press("Control+s"),
  ]);
  assert.match(save.suggestedFilename(), /\.pptx$/i);
  await click(p, "导出");
  const path = await download(p, "PPTX", "slides.pptx");
  const z = await JSZip.loadAsync(readFileSync(path));
  assert(
    (await z.file("ppt/slides/slide2.xml").async("string")).includes(
      "Slide roundtrip",
    ),
  );
  await click(p, "文件");
  await click(p, "新建空白项目");
  await click(p, "文件");
  await upload(p, "打开文件…", path);
  await click(p, "幻灯片 2");
  assert.match(await p.locator(".board").innerText(), /Slide roundtrip/);
  assert.match(await p.locator(".notes").inputValue(), /speaker note/);
  await click(p, "放映");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Escape");
  await p.locator(".top").waitFor();
  await p.close();
  console.log("PASS Slides text, shapes, PPTX roundtrip, notes, presentation");
}
async function agent() {
  const p = await open("agent");
  await p.route("https://model.test/**", async (r) => {
    const body = r.request().postDataJSON();
    assert.equal(body.model, "test");
    await r.fulfill({
      contentType: "text/event-stream",
      body:
        "data: " +
        JSON.stringify({ choices: [{ delta: { content: "**streamed**" } }] }) +
        "\n\ndata: [DONE]\n\n",
    });
  });
  await click(p, "模型设置");
  await p
    .locator("dialog input")
    .nth(0)
    .fill("https://model.test/chat/completions");
  await p.locator("dialog input").nth(2).fill("test");
  await p.locator("dialog input").nth(1).fill("temporary-key");
  await click(p, "完成");
  await p.locator("textarea").fill("stream");
  await click(p, "发送");
  await p.locator(".assistant strong").waitFor();
  await click(p, "新对话");
  await click(p, "历史对话");
  await click(p, "stream");
  await p.locator(".assistant strong").waitFor();
  assert(
    !(await p.evaluate(() =>
      JSON.stringify(localStorage).includes("temporary-key"),
    )),
  );
  await p.close();
  console.log(
    "PASS Agent SSE fixture, Markdown, history, no key in localStorage",
  );
}
async function video() {
  const p = await open("video");
  await click(p, "分割 (S)");
  assert.equal(await p.locator(".clipRow button").count(), 4);
  await click(p, "撤销");
  assert.equal(await p.locator(".clipRow button").count(), 3);
  await click(p, "添加字幕");
  await p.getByLabel("字幕内容").fill("Subtitle test");
  await click(p, "文件");
  const project = await download(p, "保存工程与素材", "demo.pfilm");
  await click(p, "文件");
  await click(p, "新建空白项目");
  await click(p, "文件");
  await upload(p, "打开文件…", project);
  assert.equal(await p.locator(".clipRow button").count(), 3);
  await click(p, "播放");
  await p.waitForTimeout(450);
  await click(p, "暂停");
  await click(p, "导出");
  const out = await download(p, "开始导出");
  assert(readFileSync(out).length > 10000);
  console.log(
    "PASS Video split, undo, subtitle, project roundtrip, playback and export",
    out,
  );
  if (existsSync(resolve(dir, "fixture.webm"))) {
    await click(p, "文件");
    await click(p, "新建空白项目");
    await upload(p, "导入素材", resolve(dir, "fixture.webm"));
    await click(p, "导出");
    const result = await download(p, "开始导出", "edited-video.bin");
    assert(readFileSync(result).length > 5000);
    console.log("PASS imported media render", result);
  }
  await p.close();
}
try {
  for (const fn of [agent, word, ppt, video])
    if (!process.env.APP || process.env.APP === fn.name)
      try {
        await fn();
      } catch (e) {
        console.error("FAIL", fn.name, e);
        errors.push(e.message);
      }
  assert.equal(errors.length, 0);
} finally {
  await browser.close();
}
