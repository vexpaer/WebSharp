import { chromium } from "playwright";

import { resolve } from "node:path";
import JSZip from "jszip";
import assert from "node:assert/strict";
const browser = await chromium.launch(
  process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: "chromium" },
);
try {
  const p = await browser.newPage({ locale: "zh-CN" });
  p.setDefaultTimeout(6000);
  p.on("dialog", (d) => d.accept());
  p.on("pageerror", console.error);
  // Substitute only the OS chooser. Use Chromium's real sandbox file handles.
  await p.addInitScript(() => {
    window.picks = 0;
    window.showSaveFilePicker = async ({ suggestedName }) => {
      picks++;
      if (window.cancelSave) throw new DOMException("cancelled", "AbortError");
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(
        picks === 1 ? suggestedName : "copy.pptx",
        { create: true },
      );
      window.original ??= handle;
      return handle;
    };
    window.showOpenFilePicker = async () => [window.original];
  });
  await p.route("https://slides.test/", (r) =>
    r.fulfill({ path: resolve("release/Positron-Studio/ppt.html") }),
  );
  await p.goto("https://slides.test/");
  const click = (name) =>
    p.getByRole("button", { name, exact: true }).first().click();
  const status = (text) =>
    p.locator(".pptSave span").filter({ hasText: text }).waitFor();
  const read = async () =>
    JSZip.loadAsync(
      Uint8Array.from(
        await p.evaluate(async () =>
          Array.from(
            new Uint8Array(await (await original.getFile()).arrayBuffer()),
          ),
        ),
      ),
    );
  await status("未保存");
  await click("文本");
  await p.locator(".board textarea").fill("ctrl-s-text");
  await p.keyboard.press("Control+s");
  await status("已保存");
  assert.match(
    await (await read()).file("ppt/slides/slide1.xml").async("string"),
    /ctrl-s-text/,
  );
  await click("文件");
  await click("新建空白项目");
  await status("未保存");
  await click("文件");
  await click("打开文件…");
  await status("已保存");
  await p.locator(".notes").fill("updated-in-place");
  await status("有更改");
  await p.keyboard.press("Control+s");
  await status("已保存");
  assert.equal(await p.evaluate(() => picks), 1);
  assert.match(
    await (await read())
      .file("ppt/notesSlides/notesSlide1.xml")
      .async("string"),
    /updated-in-place/,
  );
  await p.locator(".notes").fill("more changes");
  await p.evaluate(() => (window.cancelSave = true));
  await p.keyboard.press("Control+Shift+s");
  await status("有更改");
  await p.keyboard.press("Control+s");
  await status("已保存");
  assert.equal(await p.evaluate(() => picks), 2);
  await p.evaluate(async () => {
    const w = await original.createWritable();
    await w.write("external edit");
    await w.close();
  });
  await p.locator(".notes").fill("conflict");
  await p.keyboard.press("Control+s");
  await status("保存失败");
  assert.equal(
    await p.evaluate(async () => (await original.getFile()).text()),
    "external edit",
  );
  await p.evaluate(() => (window.cancelSave = false));
  await p.keyboard.press("Control+Shift+s");
  await status("已保存");
  assert.equal(await p.evaluate(() => picks), 3);
  console.log("PASS Ctrl+S, opened PPTX writeback, cancel, conflict, save as");
} finally {
  await browser.close();
}
