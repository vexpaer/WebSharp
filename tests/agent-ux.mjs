import { chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdirSync, readFileSync } from "node:fs";

const executablePath = process.env.CHROME_PATH || undefined;
const browser = await chromium.launch(
  executablePath ? { executablePath } : { channel: "chromium" },
);
const errors = [];
mkdirSync("dist/qa", { recursive: true });

try {
  // 1. Verify all 7 Studio & 3 SDK example HTML pages embed inline SVG favicons & styles
  for (const name of [
    "agent",
    "code",
    "video",
    "word",
    "ppt",
    "illustrator",
    "prompts",
  ]) {
    const html = readFileSync(
      resolve("release/WebSharp-Studio/" + name + ".html"),
      "utf8",
    );
    assert.match(
      html,
      /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/,
      `Missing favicon in release/WebSharp-Studio/${name}.html`,
    );
    assert.match(html, /<style>/, `Missing inlined style in ${name}.html`);
  }
  for (const name of ["terminal-workspace", "data-lab", "compute-agent"]) {
    const html = readFileSync(
      resolve("dist/examples/" + name + ".html"),
      "utf8",
    );
    assert.match(
      html,
      /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/,
      `Missing favicon in dist/examples/${name}.html`,
    );
  }

  const page = await browser.newPage({
    viewport: { width: 1400, height: 880 },
    locale: "zh-CN",
  });
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack);
  });

  await page.goto(
    pathToFileURL(resolve("release/WebSharp-Studio/agent.html")).href,
  );
  await page.locator(".composer textarea").waitFor();

  // Verify favicon & default dark theme + comfortable wide layout
  assert.match(
    await page.locator('link[rel="icon"]').getAttribute("href"),
    /^data:image\/svg\+xml,/,
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "dark",
  );
  const composerBox = await page.locator(".composerArea").boundingBox();
  assert(
    composerBox && composerBox.width >= 960,
    `Expected wider composer area (>=960px), got ${composerBox?.width}`,
  );

  // Verify bottom-left workspace address & permission button styling (no background, non-bold address)
  const bottomLeftStyles = await page.evaluate(() => {
    const ws = document.querySelector(".wsBtn");
    const perm = document.querySelector(".permBtn");
    const wsCs = ws ? getComputedStyle(ws) : null;
    const permCs = perm ? getComputedStyle(perm) : null;
    return {
      wsBg: wsCs?.backgroundColor,
      wsWeight: Number(wsCs?.fontWeight || 0),
      permBg: permCs?.backgroundColor,
    };
  });
  assert.equal(
    bottomLeftStyles.wsBg,
    "rgba(0, 0, 0, 0)",
    `Workspace button should have no background, got ${bottomLeftStyles.wsBg}`,
  );
  assert(
    bottomLeftStyles.wsWeight <= 400,
    `Workspace button should not be bold, got weight ${bottomLeftStyles.wsWeight}`,
  );
  assert.equal(
    bottomLeftStyles.permBg,
    "rgba(0, 0, 0, 0)",
    `Permission button should have no background, got ${bottomLeftStyles.permBg}`,
  );

  // Verify bottom-right model selector opens quick popover (NOT full settings dialog) and displays reasoning effort
  const modelBtn = page.locator(".modelBtn");
  await modelBtn.waitFor();
  await modelBtn.click();
  await page.locator(".modelQuickPop").waitFor();
  assert.equal(
    await page.locator("dialog.agentSettingsDialog[open]").count(),
    0,
    "Clicking model button must open quick model popover, not full Settings dialog",
  );
  await page.locator(".effortPopGrid button", { hasText: "极高" }).click();
  assert.match(await modelBtn.innerText(), /极高/);
  await page.screenshot({ path: "dist/qa/agent-model-popover.png" });
  await page.keyboard.press("Escape");

  // Verify live /command recognition highlight chip while typing (/swarm & /cu)
  const textarea = page.locator(".composer textarea");
  await textarea.fill("/cu 打开记事本");
  await page.locator(".cmdInlineMark").waitFor();
  assert.match(await page.locator(".cmdInlineMark").innerText(), /\/cu/);
  assert.match(
    await page.locator(".recognizedCmdDesc").innerText(),
    /桌面接管|Computer Use/,
  );
  assert.doesNotMatch(
    await page.locator(".recognizedCmdDesc").innerText(),
    /Codex|Antigravity|\bAGY\b/i,
  );
  await textarea.fill("/swarm hello");
  await page.locator(".cmdInlineMark").waitFor();
  assert.match(await page.locator(".cmdInlineMark").innerText(), /\/swarm/);
  assert.doesNotMatch(
    await page.locator(".recognizedCmdDesc").innerText(),
    /Codex|Antigravity|\bAGY\b/i,
  );

  // Verify permission mode selector (Ask -> Auto -> Full Access -> /mode ask)
  const permBtn = page.locator(".permBtn");
  await permBtn.waitFor();
  assert.match(await permBtn.innerText(), /Ask/);
  await permBtn.click();
  await page.getByRole("menuitemradio", { name: /Auto/ }).click();
  assert.match(await permBtn.innerText(), /Auto/);
  await permBtn.click();
  await page.getByRole("menuitemradio", { name: /Full Access/ }).click();
  assert.match(await permBtn.innerText(), /Full Access/);
  await textarea.fill("/mode ask");
  await textarea.press("Enter");
  assert.match(await permBtn.innerText(), /Ask/);

  // Inject a rich multi-round Turn with thinking + consecutive reads + edit + failed command + intermediate note + final report
  await page.evaluate(async () => {
    const dbReq = indexedDB.open("keyval-store");
    await new Promise((resolve, reject) => {
      dbReq.onupgradeneeded = () => dbReq.result.createObjectStore("keyval");
      dbReq.onsuccess = () => resolve();
      dbReq.onerror = () => reject(dbReq.error);
    });
    const db = dbReq.result;
    const tx = db.transaction("keyval", "readwrite");
    const sampleThread = {
      id: "codex-turn-fold-demo",
      title: "重构 Web# Agent 体验并补齐测试",
      cwd: "C:\\workspace\\websharp",
      updatedAt: Date.now(),
      messages: [
        {
          role: "assistant",
          content:
            "已完成前序环境分析，已确认核心目录为 `examples/studio/agent.tsx` 与 `tests/code-agent.mjs`。",
          meta: { kind: "compact", sourceCount: 18 },
        },
        {
          role: "user",
          content:
            "/swarm 帮我把思考和命令一起折叠进 Worked for，去掉思考下的复制按钮，并加上 Fork 与本地存储迁移。",
        },
        {
          role: "assistant",
          reasoning:
            "先读取 agent.tsx 和 agent.css 定位消息渲染与宽度限制，再修改 local-html.mjs 并运行全套回归测试。",
          reasoningMs: 2800,
          content: "",
          tool_calls: [
            {
              id: "r1",
              type: "function",
              function: {
                name: "read",
                arguments: JSON.stringify({
                  path: "C:\\workspace\\websharp\\examples\\studio\\agent.tsx",
                }),
              },
            },
            {
              id: "r2",
              type: "function",
              function: {
                name: "read",
                arguments: JSON.stringify({
                  path: "C:\\workspace\\websharp\\examples\\studio\\agent.css",
                }),
              },
            },
            {
              id: "c1",
              type: "function",
              function: {
                name: "edit",
                arguments: JSON.stringify({
                  path: "C:\\workspace\\websharp\\tests\\local-html.mjs",
                  old_text: "const timeout = 5000;",
                  new_text: "const timeout = 9000;\nconst retries = 2;",
                }),
              },
            },
            {
              id: "c2",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({
                  command:
                    "Get-Content ux-package.log -Tail 8; git diff --check",
                }),
              },
            },
            {
              id: "c3",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({ command: "pnpm test:studio" }),
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "r1",
          content: "1 | import { request } from './model';",
          meta: {
            kind: "tool",
            toolName: "read",
            args: {
              path: "C:\\workspace\\websharp\\examples\\studio\\agent.tsx",
            },
            ok: true,
            durationMs: 35,
          },
        },
        {
          role: "tool",
          tool_call_id: "r2",
          content: "1 | body.agent { --content-max: 1020px; }",
          meta: {
            kind: "tool",
            toolName: "read",
            args: {
              path: "C:\\workspace\\websharp\\examples\\studio\\agent.css",
            },
            ok: true,
            durationMs: 28,
          },
        },
        {
          role: "tool",
          tool_call_id: "c1",
          content:
            "已更新 C:\\workspace\\websharp\\tests\\local-html.mjs (+10 -2)",
          meta: {
            kind: "tool",
            toolName: "edit",
            args: { path: "C:\\workspace\\websharp\\tests\\local-html.mjs" },
            ok: true,
            durationMs: 42,
            diff: {
              path: "C:\\workspace\\websharp\\tests\\local-html.mjs",
              added: 10,
              removed: 2,
              created: false,
              before: "const timeout = 5000;\n",
              after: "const timeout = 9000;\nconst retries = 2;\n",
              patch:
                "@@ -12,4 +12,12 @@\n import assert from 'node:assert/strict';\n-const timeout = 5000;\n-let ok = false;\n+const timeout = 9000;\n+const retries = 2;\n+let ok = true;",
            },
          },
        },
        {
          role: "tool",
          tool_call_id: "c2",
          content: "Get-Content: Cannot find path 'ux-package.log'\nexit 1",
          meta: {
            kind: "tool",
            toolName: "shell",
            args: {
              command: "Get-Content ux-package.log -Tail 8; git diff --check",
            },
            ok: false,
            exitCode: 1,
            durationMs: 310,
          },
        },
        {
          role: "tool",
          tool_call_id: "c3",
          content: "PASS Agent SSE fixture\nexit 0",
          meta: {
            kind: "tool",
            toolName: "shell",
            args: { command: "pnpm test:studio" },
            ok: true,
            exitCode: 0,
            durationMs: 4180,
          },
        },
        {
          role: "assistant",
          content: "回归测试已通过，我再核对一次最终打包产物与版本号。",
        },
        {
          role: "assistant",
          reasoning: "核对完毕，整理最终汇报给用户。",
          reasoningMs: 900,
          content:
            '已经完成 **Web# Agent** 全部升级：\n\n```ts\nexport type WidthMode = "compact" | "comfortable" | "wide" | "full";\n```\n\n- 思考过程、工具步骤与中间汇报已合并进 `Worked for ...` 统一折叠条\n- 右侧检查器支持 Diff / 蜂群与子 Agent / 上下文分布 / 文件\n- 消息底部保留 **复制 / Fork**',
          meta: { kind: "report", turnDurationMs: 615000 },
        },
      ],
    };
    tx.objectStore("keyval").put([sampleThread], "studio.agent.1");
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    localStorage.setItem("agent.thread", sampleThread.id);
  });

  await page.reload();
  await page.locator(".turnWorkTray").waitFor();

  // Verify recognized /command pill rendered in sent user message
  assert.match(await page.locator(".user .cmdPill").innerText(), /\/swarm/);

  // Verify Antigravity-style ChangesReviewBar above composer ("1 个文件已变更 +10 -2") & expandable review
  const changesBar = page.locator(".changesBar");
  await changesBar.waitFor();
  assert.match(await changesBar.innerText(), /\+10/);
  assert.match(await changesBar.innerText(), /-2/);
  await page.locator(".changesBarToggle").click();
  await page.locator(".changesFileList").waitFor();
  assert.match(await page.locator(".changesFileList").innerText(), /local-html\.mjs/);
  await page.locator(".changesReviewBtn").click();
  await page.locator(".rightSidebar").waitFor();
  assert.match(await page.locator(".rightSidebar").innerText(), /local-html\.mjs/);

  // Verify Right Inspector Sidebar Context tab (Claude Code style 100-dot grid + breakdown)
  await page.locator(".inspectorTabs button", { hasText: "上下文" }).click();
  await page.locator(".ctxDotGrid").waitFor();
  assert.equal(await page.locator(".ctxDot").count(), 100);
  await page.screenshot({ path: "dist/qa/agent-sidebar-context.png" });
  // Close sidebar so layout assertions stay clean
  await page.locator('button[aria-label="关闭右侧边栏"]').click();

  // Completed turn with final report MUST auto-collapse into "Worked for 10m 15s"
  const trayHead = page.locator(".turnWorkHead");
  assert.equal(await trayHead.getAttribute("aria-expanded"), "false");
  assert.match(await trayHead.innerText(), /Worked for 10m 15s/);
  await page.screenshot({ path: "dist/qa/agent-worked-collapsed.png" });

  // Expand "Worked for ..." -> thinking + merged explore group + edit + failed command + intermediate report all live inside!
  await trayHead.click();
  assert.equal(await trayHead.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".thinkStep").count(), 2);
  assert.equal(
    await page.locator(".turnWorkTray button[aria-label='复制']").count(),
    0,
  );
  assert.match(
    await page.locator(".exploreSubGroup").innerText(),
    /查阅了 2 项/,
  );
  await page.screenshot({ path: "dist/qa/agent-worked-expanded.png" });

  // Final assistant message has Copy + Fork, and NO Regenerate ("重新生成")
  const finalActions = page.locator("article.assistant .messageActions").last();
  assert.equal(
    await finalActions.locator("button[aria-label='复制']").count(),
    1,
  );
  assert.equal(
    await finalActions.locator("button[aria-label='Fork']").count(),
    1,
  );
  assert.equal(await page.locator("button[aria-label='重新生成']").count(), 0);

  // Test clicking Fork creates a new branched conversation
  await finalActions.locator("button[aria-label='Fork']").click();
  await page.locator(".toast").getByText("已从此处创建分支对话").waitFor();
  assert.match(await page.locator(".headline input").inputValue(), /^Fork · /);

  // Open spacious Settings dialog & verify size >= 800px and NO bold fonts anywhere inside!
  await page.getByRole("button", { name: "模型设置" }).click();
  const dlg = page.locator("dialog.agentSettingsDialog");
  await dlg.waitFor();
  const dlgBox = await dlg.boundingBox();
  assert(
    dlgBox && dlgBox.width >= 820,
    `Expected spacious Settings dialog (>=820px wide), got ${dlgBox?.width}`,
  );
  const maxSettingsWeight = await dlg.evaluate((el) => {
    let maxW = 0;
    for (const node of el.querySelectorAll("*")) {
      const w = Number(getComputedStyle(node).fontWeight || 400);
      if (w > maxW) maxW = w;
    }
    return maxW;
  });
  assert(
    maxSettingsWeight <= 400,
    `Settings dialog must have no bold fonts (<=400), found font-weight ${maxSettingsWeight}`,
  );

  // Verify GPT OAuth login mode toggle + model chips
  await page.getByRole("button", { name: "ChatGPT / GPT 账号登录" }).click();
  await page.getByRole("button", { name: "使用 ChatGPT 账号登录" }).waitFor();
  await page.getByRole("button", { name: "gpt-5.3-codex" }).waitFor();
  await page.getByRole("button", { name: "自定义 API（OpenAI 兼容）" }).click();

  // Configure mock API and test editing Settings WHILE busy + live shimmer "Working..."
  await dlg.locator("input").nth(0).fill("http://127.0.0.1:45678");
  await dlg.locator("input").nth(2).fill("mock-model");

  // Verify Computer Use section in Permissions tab
  await page.locator(".settingsNav button", { hasText: "权限与安全" }).click();
  await page.getByText("桌面接管与视觉自动化").waitFor();
  await page.getByText("OS 沙箱（需切换无沙箱）").waitFor();

  await page.locator(".settingsNav button", { hasText: "存储与迁移" }).click();
  await page.getByText("选择本机目录并迁移…").waitFor();
  await page.getByText("导出全部对话 (.json)").waitFor();
  await page.screenshot({ path: "dist/qa/agent-settings-storage.png" });
  await page.locator(".settingsNav button", { hasText: "外观与折叠" }).click();
  await page.getByText("对话内容区宽度").waitFor();
  await page.screenshot({ path: "dist/qa/agent-settings-appearance.png" });
  await page.getByRole("button", { name: "完成" }).click();

  // Verify editing Settings while Agent is actively working + Codex shimmer Working...
  let releaseStream;
  const streamGate = new Promise((res) => (releaseStream = res));
  await page.route("http://127.0.0.1:45678/**", async (r) => {
    await streamGate;
    await r.fulfill({
      contentType: "text/event-stream",
      body:
        "data: " +
        JSON.stringify({
          choices: [{ delta: { content: "Live-settings-ok" } }],
        }) +
        "\n\ndata: [DONE]\n\n",
    });
  });
  await textarea.fill("Check live settings during run");
  await textarea.press("Enter");
  await page.locator(".shimmerText").waitFor();
  // Settings button MUST remain clickable while busy!
  await page.getByRole("button", { name: "模型设置" }).click();
  await dlg.waitFor();
  await page.getByRole("button", { name: "完成" }).click();
  releaseStream();
  await page.getByText("Live-settings-ok").waitFor();

  await page.close();

  // 1b. Verify Right Inspector universal file browser & previewer (subdirectory, PDF, PNG, CSV, Markdown, Binary Hex) + /cu mode toggle
  const fsPage = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  fsPage.setDefaultTimeout(7000);
  fsPage.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack);
  });
  await fsPage.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem("agent.cwd", "/mock-workspace");
    const enc = new TextEncoder();
    // Minimal 1x1 red PNG
    const pngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const b64ToU8 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const elfBytes = new Uint8Array([
      0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
      0xde, 0xad, 0xbe, 0xef,
    ]);
    const pdfBytes = enc.encode(
      "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
    );
    const vfs = {
      "/mock-workspace/docs/report.pdf": pdfBytes,
      "/mock-workspace/docs/pixel.png": b64ToU8(pngB64),
      "/mock-workspace/docs/data.csv": enc.encode("Name,Score\nWebSharp,100\nCodex,99\n"),
      "/mock-workspace/README.md": enc.encode("# Web# Studio\n\nPDF & multi-format preview works!"),
      "/mock-workspace/app.bin": elfBytes,
    };
    const dirs = {
      "/mock-workspace": [
        { name: "docs", kind: "directory" },
        { name: "README.md", kind: "file", size: String(vfs["/mock-workspace/README.md"].length) },
        { name: "app.bin", kind: "file", size: String(elfBytes.length) },
      ],
      "/mock-workspace/docs": [
        { name: "report.pdf", kind: "file", size: String(pdfBytes.length) },
        { name: "pixel.png", kind: "file", size: String(vfs["/mock-workspace/docs/pixel.png"].length) },
        { name: "data.csv", kind: "file", size: String(vfs["/mock-workspace/docs/data.csv"].length) },
      ],
    };
    const tickets = new Map();
    const mkPb2 = (kind, streamId, payload = new Uint8Array(0), flags = 0) => {
      const buf = new Uint8Array(24 + payload.length);
      const v = new DataView(buf.buffer);
      v.setUint32(0, 0x324250, true);
      buf[4] = kind;
      buf[5] = flags;
      v.setUint32(8, streamId, true);
      v.setUint32(12, payload.length, true);
      buf.set(payload, 24);
      return buf.buffer;
    };
    class MockWS {
      constructor() {
        this.readyState = 0;
        this.binaryType = "arraybuffer";
        this._listeners = {};
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.({});
          (this._listeners.open || []).forEach((fn) => fn({}));
        }, 0);
      }
      addEventListener(type, fn) {
        (this._listeners[type] ||= []).push(fn);
      }
      removeEventListener(type, fn) {
        this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn);
      }
      _emit(data) {
        const ev = { data };
        this.onmessage?.(ev);
        (this._listeners.message || []).forEach((fn) => fn(ev));
      }
      send(raw) {
        if (typeof raw === "string") {
          setTimeout(() => this._emit(mkPb2(2, 0)), 0);
          return;
        }
        const u8 = new Uint8Array(raw instanceof ArrayBuffer ? raw : raw.buffer);
        const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const kind = u8[4];
        const sid = v.getUint32(8, true);
        if (kind === 1) {
          const meta = JSON.parse(new TextDecoder().decode(u8.subarray(24)));
          const bytes = tickets.get(meta.ticket) || new Uint8Array(0);
          setTimeout(() => {
            this._emit(mkPb2(2, sid));
            this._emit(mkPb2(3, sid, bytes, 1));
          }, 0);
        } else if (kind === 8) {
          this._emit(mkPb2(9, sid, u8.subarray(24)));
        }
      }
      close() {
        this.readyState = 3;
      }
    }
    MockWS.OPEN = 1;
    window.WebSocket = MockWS;

    window.addEventListener("message", (ev) => {
      const m = ev.data;
      if (!m || m.bridge !== "websharp.request") return;
      const reply = (result) =>
        window.postMessage({ bridge: "websharp.response", id: m.id, ok: true, result }, "*");
      if (m.op === "session.probe") {
        return reply({
          available: true,
          extensionInstalled: true,
          hostConnected: true,
          protocolVersion: 2,
          runtimeVersion: "0.1.0",
          platform: "linux",
          mode: "full",
          sandboxMode: "unsandboxed",
          capabilities: ["session.open", "session.info", "session.mux.open", "fs.list", "fs.stat", "fs.read.open"],
        });
      }
      if (m.op === "session.open") return reply("mock-sid");
      if (m.op === "session.info") {
        return reply({
          origin: "file://agent.html",
          mode: "full",
          sandboxMode: "unsandboxed",
          platform: "linux",
          capabilities: ["session.open", "session.info", "session.mux.open", "fs.list", "fs.stat", "fs.read.open"],
        });
      }
      if (m.op === "session.mux.open") {
        return reply({ url: "ws://127.0.0.1:9/mux", ticket: "mux-t", sessionId: "mock-sid", protocol: "pb2" });
      }
      if (m.op === "fs.list") {
        const p = m.params?.ref?.path || "/mock-workspace";
        return reply({ items: dirs[p] || [] });
      }
      if (m.op === "fs.stat") {
        const p = m.params?.ref?.path || "";
        const bytes = vfs[p];
        return reply({
          name: p.split("/").pop(),
          kind: bytes ? "file" : "directory",
          size: bytes ? String(bytes.length) : "0",
        });
      }
      if (m.op === "fs.read.open") {
        const p = m.params?.ref?.path || "";
        const tid = "t-" + Math.random().toString(36).slice(2);
        tickets.set(tid, vfs[p] || new Uint8Array(0));
        return reply({ url: "ws://127.0.0.1:9/pb", ticket: tid, sessionId: "mock-sid", protocol: "pb2" });
      }
    });
  });

  await fsPage.goto(
    pathToFileURL(resolve("release/WebSharp-Studio/agent.html")).href,
  );
  await fsPage.locator(".composer textarea").waitFor();
  // Open right sidebar -> Files tab
  await fsPage.getByRole("button", { name: "右侧边栏" }).click();
  await fsPage.locator(".inspectorTabs button", { hasText: "工作区" }).click();
  await fsPage.locator(".wsFileName", { hasText: "docs" }).waitFor();

  // Navigate into subdirectory docs/ and open PDF!
  await fsPage.locator(".wsFileName", { hasText: "docs" }).click();
  await fsPage.locator(".wsBreadcrumbs").getByText("docs").waitFor();
  await fsPage.locator(".wsFileName", { hasText: "report.pdf" }).click();
  const pdfFrame = fsPage.locator("iframe.filePreviewPdf");
  await pdfFrame.waitFor();
  assert.match(
    (await pdfFrame.getAttribute("src")) || "",
    /^blob:/,
    "PDF preview must render native blob: iframe",
  );
  await fsPage.screenshot({ path: "dist/qa/agent-sidebar-pdf.png" });

  // Go back to docs/ and open PNG image
  await fsPage.locator(".filePreviewBar .backBtn").click();
  await fsPage.locator(".wsFileName", { hasText: "pixel.png" }).click();
  const imgEl = fsPage.locator("img.filePreviewImg");
  await imgEl.waitFor();
  await fsPage.getByText(/1 × 1 px/).waitFor();

  // Go back to docs/ and open CSV table
  await fsPage.locator(".filePreviewBar .backBtn").click();
  await fsPage.locator(".wsFileName", { hasText: "data.csv" }).click();
  await fsPage.locator("table.filePreviewTable").waitFor();
  await fsPage.locator("table.filePreviewTable").getByText("WebSharp").waitFor();

  // Navigate back to root via breadcrumb and inspect Markdown & Binary ELF hex dump
  await fsPage.locator(".filePreviewBar .backBtn").click();
  await fsPage.locator(".wsBreadcrumbs .crumbBtn").first().click();
  await fsPage.locator(".wsFileName", { hasText: "README.md" }).click();
  await fsPage.locator(".filePreviewDoc").getByText("PDF & multi-format preview works!").waitFor();
  await fsPage.locator(".filePreviewBar .backBtn").click();
  await fsPage.locator(".wsFileName", { hasText: "app.bin" }).click();
  await fsPage.locator(".filePreviewBinary").getByText("Linux ELF Binary").waitFor();
  await fsPage.locator("pre.filePreviewCode.hexDump").waitFor();
  await fsPage.close();

  // 2. Verify automatic English i18n (en-US browser locale) on Agent
  const enPage = await browser.newPage({
    viewport: { width: 1360, height: 860 },
    locale: "en-US",
  });
  enPage.setDefaultTimeout(7000);
  enPage.on("pageerror", (e) => errors.push(e.message));
  await enPage.goto(
    pathToFileURL(resolve("release/WebSharp-Studio/agent.html")).href,
  );
  await enPage.getByRole("button", { name: "Settings" }).waitFor();
  await enPage.getByRole("button", { name: "New Chat" }).waitFor();
  // Verify manual language toggle in header switches to Chinese immediately
  await enPage.locator(".langBtn").click();
  await enPage.getByRole("button", { name: "简体中文" }).click();
  await enPage.getByRole("button", { name: "模型设置" }).waitFor();
  await enPage.close();

  // 3. Verify Illustrator vector editor (zh-CN + en-US + drawing + SVG export)
  const aiPage = await browser.newPage({
    viewport: { width: 1400, height: 880 },
    locale: "en-US",
  });
  aiPage.setDefaultTimeout(7000);
  aiPage.on("pageerror", (e) => errors.push(e.message));
  await aiPage.goto(
    pathToFileURL(resolve("release/WebSharp-Studio/illustrator.html")).href,
  );
  await aiPage.locator("svg.aiSvgHost").first().waitFor();
  await aiPage.getByText("Layers").first().waitFor();
  // Switch to Rectangle tool (M) and drag on canvas to draw a new shape
  await aiPage.keyboard.press("m");
  const svgBox = await aiPage
    .locator("svg.aiSvgHost")
    .first()
    .boundingBox();
  assert(svgBox && svgBox.width > 200, "Illustrator SVG canvas must render");
  await aiPage.mouse.move(svgBox.x + 120, svgBox.y + 120);
  await aiPage.mouse.down();
  await aiPage.mouse.move(svgBox.x + 240, svgBox.y + 200, { steps: 4 });
  await aiPage.mouse.up();
  await aiPage.screenshot({ path: "dist/qa/illustrator.png" });
  // Switch to Direct Selection (A) without error
  await aiPage.keyboard.press("a");
  // Export SVG download
  await aiPage.getByRole("button", { name: "Export" }).click();
  const [svgDl] = await Promise.all([
    aiPage.waitForEvent("download"),
    aiPage.getByRole("button", { name: /SVG/ }).first().click(),
  ]);
  assert.match(svgDl.suggestedFilename(), /\.svg$/i);
  await aiPage.close();

  // 4. Verify Prompt Notebook (en-US + variables playground + versions diff + Send to Agent handoff)
  const pnCtx = await browser.newContext({
    viewport: { width: 1400, height: 880 },
    locale: "en-US",
  });
  const pnPage = await pnCtx.newPage();
  pnPage.setDefaultTimeout(7000);
  pnPage.on("pageerror", (e) => errors.push(e.message));
  await pnPage.goto(
    pathToFileURL(resolve("release/WebSharp-Studio/prompts.html")).href,
  );
  await pnPage.getByRole("button", { name: "New Prompt" }).waitFor();
  await pnPage.locator('[data-testid="prompt-preview"]').waitFor();
  // Edit variable input in Playground and verify live preview updates
  const langVarInput = pnPage
    .locator(".pnVarField", { hasText: "language" })
    .locator("input, textarea")
    .first();
  await langVarInput.fill("Rust2026");
  await pnPage
    .locator('[data-testid="prompt-preview"]')
    .getByText("Rust2026")
    .first()
    .waitFor();
  await pnPage.screenshot({ path: "dist/qa/prompts.png" });
  // Switch to Versions & Diff tab and save a new snapshot
  await pnPage.getByRole("tab", { name: /Versions/ }).click();
  await pnPage.locator(".pnDiffBox").waitFor();
  // Click Send to Agent -> verify handoff arrives in Agent composer!
  const [agentPopup] = await Promise.all([
    pnCtx.waitForEvent("page"),
    pnPage.locator(".pnSendAgentTop").click(),
  ]);
  await agentPopup.locator(".composer textarea").waitFor();
  const handedVal = await agentPopup.locator(".composer textarea").inputValue();
  assert(
    handedVal.includes("Rust2026"),
    `Expected Prompt Notebook handoff in Agent composer, got: ${handedVal.slice(0, 80)}`,
  );
  await pnCtx.close();

  assert.deepEqual(errors, []);
  console.log(
    "PASS Agent UX (Codex model/effort popover, non-bold spacious settings, live busy settings, shimmer Working..., ChangesReviewBar, Right Inspector 100-dot Context, /command highlight, Worked-for folding) + auto i18n (zh/en) + Illustrator + Prompt Notebook handoff + all 10 favicons",
  );
} finally {
  await browser.close();
}
