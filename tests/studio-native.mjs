import { createServer } from "node:http";
import { enableTestLoopback } from "../tools/test-network.mjs";
import { runtime, uuid } from "./runtime.mjs";
import { chromium } from "playwright";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  readdirSync,
  statSync,
  copyFileSync,
  mkdirSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { readFileSync, writeFileSync } from "node:fs";
const rt = await runtime(),
  browser = await chromium.launch({ channel: "chromium" });
const firstTerminalPrompt = Promise.withResolvers();
let cancelFirstTerminal = true;
let videoDir;
const click = (p, name) =>
  p.getByRole("button", { name, exact: true }).first().click();
async function app(name) {
  const p = await browser.newPage({ locale: "zh-CN" }),
    host = await rt.host();
  const local = process.argv.includes("--local");
  const origin = local
      ? pathToFileURL(resolve("release/WebSharp-Studio", name + ".html")).href
      : "https://" + name + ".websharp.test",
    ctx = { origin, doc: uuid() };
  if (!local) {
    await enableTestLoopback(p, [origin]);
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
  }
  p.setDefaultTimeout(9000);
  p.on("pageerror", console.error);
  assert((await host.call("grant.approve", { mode: "full" }, ctx)).ok);
  await p.exposeFunction("testCall", async (q) => {
    if (!/^(session|terminal|process|job|fs|environment|network)\./.test(q.op))
      throw Error("bad op");
    if (q.op === "terminal.open" && cancelFirstTerminal) {
      cancelFirstTerminal = false;
      await firstTerminalPrompt.promise;
      return { ok: false, error: { code: "CANCELLED" }, id: q.id };
    }
    if (q.op === "fs.select") {
      if (name === "video") {
        // A mocked picker does not install a Windows ACL. Keep the real
        // encoder sandboxed by choosing a directory under this app's root.
        const folder = uuid();
        const made = await host.call(
          "fs.mkdir",
          { ref: { root: "app", path: folder } },
          { ...ctx, sessionId: q.sessionId },
        );
        assert(made.ok, JSON.stringify(made.error));
        videoDir = readdirSync(join(rt.root, "apps"))
          .map((id) => join(rt.root, "apps", id, "data", folder))
          .find((dir) => existsSync(dir));
        assert(videoDir);
        return { ok: true, result: { path: videoDir }, id: q.id };
      }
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
      assert.equal(q.params.command, "Write-Output WebSharpTest");
    if (q.op === "network.open") {
      assert.equal(name, "agent");
      assert.deepEqual(Object.keys(q.params).sort(), ["method", "url"]);
      assert(!JSON.stringify(q).includes("test-key"));
    } else if (q.op === "process.spawn")
      assert.match(q.params.executable, /ff(mpeg|probe)(\.exe)?$/i);
    const r = await host.call(q.op, q.params, {
      ...ctx,
      id: q.id,
      sessionId: q.sessionId,
    });
    if (!r.ok && r.error.code !== "NOT_FOUND") console.log(q.op, r.error);
    return r;
  });
  await p.addInitScript(() =>
    addEventListener("message", async (e) => {
      if (e.data?.bridge === "websharp.request")
        postMessage(
          { ...(await window.testCall(e.data)), bridge: "websharp.response" },
          location.protocol === "file:" ? "/" : location.origin,
        );
    }),
  );
  await p.goto(local ? origin : origin + "/" + name + ".html");
  await p.getByText("已连接", { exact: true }).waitFor();
  return p;
}
try {
  const code = await app("code");
  const file = join(rt.root, "test-editor.js");
  writeFileSync(file, "let value = 1;\r\n");
  await click(code, "打开文件夹");
  await code
    .locator(".explore")
    .getByText("test-editor.js", { exact: true })
    .click();
  await code
    .locator(".activeDoc")
    .getByText("test-editor.js", { exact: true })
    .waitFor();
  await code.keyboard.press("Control+Home");
  await code.keyboard.insertText("// edited ");
  await code.keyboard.press("Control+s");
  await code.getByText("已保存 test-editor.js", { exact: false }).waitFor();
  assert.equal(readFileSync(file, "utf8"), "// edited let value = 1;\r\n");
  await click(code, "集成终端");
  const launch = code.getByRole("button", { name: /启动 PowerShell/ });
  await launch.click();
  await code
    .getByRole("status")
    .filter({ hasText: "正在启动 PowerShell" })
    .waitFor();
  firstTerminalPrompt.resolve();
  await code
    .getByRole("status")
    .filter({ hasText: "PowerShell 启动已取消" })
    .waitFor();
  await launch.click();
  await code
    .locator(".xterm-rows")
    .filter({ hasText: /PS\s+[a-z]:\\/i })
    .waitFor({ timeout: 45000 });
  await code.keyboard.type("echo (12345+9876)");
  await code.keyboard.press("Enter");
  await code
    .locator(".xterm-rows")
    .getByText("22221", { exact: false })
    .first()
    .waitFor();
  await click(code, "关闭面板");
  await code.close();
  console.log("PASS editor native folder, CRLF writeback, PowerShell PTY");
  const agent = await app("agent");
  await agent.locator("textarea").fill("/run Write-Output WebSharpTest");
  await click(agent, "发送");
  await agent
    .locator(".tool pre")
    .filter({ hasText: /WebSharpTest\s+exit 0/ })
    .waitFor({ state: "attached" });
  console.log("PASS agent native PowerShell through SDK");
  const localModel = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer test-key")
      return res.writeHead(401).end();
    if (req.url === "/v1/models")
      return res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          data: [{ id: "local-model", context_window: 32768 }],
        }),
      );
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    if (req.url !== "/v1/chat/completions" || !body.includes("你好"))
      return res.writeHead(400).end();
    res
      .writeHead(200, { "Content-Type": "text/event-stream" })
      .end(
        'data: {"choices":[{"delta":{"content":"本地回复"}}]}\n\ndata: [DONE]\n\n',
      );
  });
  await new Promise((r) => localModel.listen(0, "127.0.0.1", r));
  try {
    await click(agent, "新对话");
    await click(agent, "模型设置");
    const addr = agent.locator("dialog input").first();
    await addr.fill("http://127.0.0.1:" + localModel.address().port);
    await agent.locator("input[type=password]").fill("test-key");
    await click(agent, "获取上游模型");
    await agent.locator("dialog small").waitFor();
    assert.match(await agent.locator("dialog small").innerText(), /已获取/);
    assert.equal(
      await agent.locator("input[type=number]").inputValue(),
      "32768",
    );
    await click(agent, "完成");
    await agent.locator("textarea").fill("你好");
    await click(agent, "发送");
    await agent.getByText("本地回复", { exact: true }).waitFor();
    console.log(
      "PASS local model discovery and streamed chat through native channel",
    );
    if (process.env.TEST_LOCAL_LIST) {
      await click(agent, "模型设置");
      await addr.fill("http://127.0.0.1:3425");
      await click(agent, "获取上游模型");
      await agent.locator("select").waitFor();
      console.log(
        "PASS 3425 discovery",
        await agent.locator("select option").count(),
      );
    }
  } finally {
    localModel.close();
  }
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
      await click(page, "通过 Web# 打开…");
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
      videoDir,
      readdirSync(videoDir).find((f) => f.endsWith(".mp4")),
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
    assert.ok(!readdirSync(videoDir).some((f) => f.startsWith("WebSharp-")));
    console.log(
      "PASS native 12 s H264/AAC export, 360 frames, no render folder left",
    );
  }
} finally {
  await browser.close();
  await rt.close();
}
