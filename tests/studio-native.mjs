import { runtime, uuid } from "./runtime.mjs";
import { chromium } from "playwright";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readdirSync, statSync, copyFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { readFileSync } from "node:fs";
const rt = await runtime(),
  browser = await chromium.launch({ channel: "chromium" });
const click = (p, name) =>
  p.getByRole("button", { name, exact: true }).first().click();
async function app(name) {
  const p = await browser.newPage(),
    host = await rt.host();
  const local = process.argv.includes("--local");
  const origin = local
      ? pathToFileURL(resolve("release/Positron-Studio", name + ".html")).href
      : "https://" + name + ".positron.test",
    ctx = { origin, doc: uuid() };
  if (!local)
    await p.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== origin ||
        ![".html", ".js", ".css"].includes(
          url.pathname.slice(name.length + 1),
        ) ||
        !url.pathname.startsWith("/" + name)
      )
        return route.abort();
      return route.fulfill({
        path: resolve("dist/examples", url.pathname.slice(1)),
      });
    });
  await p.goto(local ? origin : origin + "/" + name + ".html");
  p.setDefaultTimeout(9000);
  p.on("pageerror", console.error);
  assert((await host.call("grant.approve", { mode: "full" }, ctx)).ok);
  await p.exposeFunction("testCall", async (q) => {
    if (!/^(session|process|job|fs|environment)\./.test(q.op))
      throw Error("bad op");
    if (q.op === "fs.select") {
      const path =
        q.params.kind === "file"
          ? join(
              rt.root,
              readdirSync(rt.root).find((f) => f.endsWith(".pptx")),
            )
          : rt.root;
      return { ok: true, result: { path }, id: q.id };
    }
    if (q.op === "process.shell")
      assert.equal(q.params.command, "Write-Output PositronTest");
    if (q.op === "process.spawn")
      assert.match(q.params.executable, /ff(mpeg|probe)(\.exe)?$/i);
    const r = await host.call(q.op, q.params, {
      ...ctx,
      id: q.id,
      sessionId: q.sessionId,
    });
    if (!r.ok && r.error.code !== "NOT_FOUND") console.log(q.op, r.error);
    return r;
  });
  await p.evaluate(() =>
    addEventListener("message", async (e) => {
      if (e.data?.bridge === "positron.request")
        postMessage(
          { ...(await window.testCall(e.data)), bridge: "positron.response" },
          location.protocol === "file:" ? "/" : location.origin,
        );
    }),
  );
  await click(p, "本地连接");
  await click(p, "连接 Positron");
  await p.getByText("已连接", { exact: true }).waitFor();
  return p;
}
try {
  const agent = await app("agent");
  await agent.locator("textarea").fill("/run Write-Output PositronTest");
  await click(agent, "发送");
  await click(agent, "允许本次");
  await agent.locator(".tool").waitFor();
  assert.match(
    await agent.locator(".tool pre").textContent(),
    /PositronTest\s+exit 0/,
  );
  console.log("PASS agent native PowerShell through SDK");
  await agent.close();
  for (const [name, ext] of [
    ["word", "docx"],
    ["ppt", "pptx"],
  ]) {
    const page = await app(name);
    await click(page, "导出");
    await click(page, "保存 " + ext.toUpperCase() + " 到本地…");
    await page.getByText("已写入所选目录", { exact: false }).waitFor();
    assert(
      statSync(
        join(
          rt.root,
          readdirSync(rt.root).find((f) => f.endsWith("." + ext)),
        ),
      ).size > 5000,
    );
    console.log("PASS", ext, "native save via SDK");
    if (name === "ppt") {
      const original = join(
        rt.root,
        readdirSync(rt.root).find((f) => f.endsWith(".pptx")),
      );
      page.on("dialog", (d) => d.accept());
      await click(page, "文件");
      await click(page, "通过 Positron 打开…");
      const saved = page.locator(".pptSave span").filter({ hasText: "已保存" });
      await saved.waitFor();
      await page.locator(".notes").fill("local-save-check");
      await page.keyboard.press("Control+s");
      await saved.waitFor();
      const zip = await JSZip.loadAsync(readFileSync(original));
      assert.match(
        await zip.file("ppt/notesSlides/notesSlide1.xml").async("string"),
        /local-save-check/,
      );
      console.log(
        "PASS original PPTX updated in place via native file channel",
      );
    }
    await page.close();
  }
  if (process.env.APP !== "ppt") {
    const page = await app("video");
    await click(page, "导出");
    await click(page, "用本机 FFmpeg 逐帧导出 MP4…");
    const toast = await page.locator(".toast").innerText({ timeout: 150000 });
    assert.match(toast, /已保存/);
    const out = join(
      rt.root,
      readdirSync(rt.root).find((f) => f.endsWith(".mp4")),
    );
    mkdirSync("dist/qa", { recursive: true });
    copyFileSync(out, "dist/qa/film-native.mp4");
    const media = JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_streams", "-of", "json", out],
        { encoding: "utf8" },
      ),
    );
    assert.equal(media.streams[0].nb_frames, "360");
    assert.equal(media.streams[1].codec_name, "aac");
    assert.ok(!readdirSync(rt.root).some((f) => f.startsWith("Positron-")));
    console.log(
      "PASS native 12 s H264/AAC export, 360 frames, no render folder left",
    );
  }
} finally {
  await browser.close();
  await rt.close();
}
