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
  // 7. Verify all Studio & SDK example HTML pages embed inline SVG favicons
  for (const name of ["agent", "code", "video", "word", "ppt"]) {
    const html = readFileSync(
      resolve("release/Positron-Studio/" + name + ".html"),
      "utf8",
    );
    assert.match(
      html,
      /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/,
      `Missing favicon in release/Positron-Studio/${name}.html`,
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
    viewport: { width: 1360, height: 860 },
  });
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack);
  });

  await page.goto(
    pathToFileURL(resolve("release/Positron-Studio/agent.html")).href,
  );
  await page.locator(".composer textarea").waitFor();

  // Verify favicon in live DOM
  assert.match(
    await page.locator('link[rel="icon"]').getAttribute("href"),
    /^data:image\/svg\+xml,/,
  );

  // Verify default dark theme + comfortable wide layout (> 900px on 1360px viewport)
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "dark",
  );
  const composerBox = await page.locator(".composerArea").boundingBox();
  assert(
    composerBox && composerBox.width >= 960,
    `Expected wider composer area (>=960px), got ${composerBox?.width}`,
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
  const textarea = page.locator(".composer textarea");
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
      title: "重构 Positron Agent 体验并补齐测试",
      cwd: "C:\\workspace\\positron",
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
            "帮我把思考和命令一起折叠进 Worked for，去掉思考下的复制按钮，并加上 Fork 与本地存储迁移。",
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
                  path: "C:\\workspace\\positron\\examples\\studio\\agent.tsx",
                }),
              },
            },
            {
              id: "r2",
              type: "function",
              function: {
                name: "read",
                arguments: JSON.stringify({
                  path: "C:\\workspace\\positron\\examples\\studio\\agent.css",
                }),
              },
            },
            {
              id: "c1",
              type: "function",
              function: {
                name: "edit",
                arguments: JSON.stringify({
                  path: "C:\\workspace\\positron\\tests\\local-html.mjs",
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
              path: "C:\\workspace\\positron\\examples\\studio\\agent.tsx",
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
              path: "C:\\workspace\\positron\\examples\\studio\\agent.css",
            },
            ok: true,
            durationMs: 28,
          },
        },
        {
          role: "tool",
          tool_call_id: "c1",
          content:
            "已更新 C:\\workspace\\positron\\tests\\local-html.mjs (+10 -2)",
          meta: {
            kind: "tool",
            toolName: "edit",
            args: { path: "C:\\workspace\\positron\\tests\\local-html.mjs" },
            ok: true,
            durationMs: 42,
            diff: {
              path: "C:\\workspace\\positron\\tests\\local-html.mjs",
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
            '已经完成 **Positron Agent** 全部 7 项升级：\n\n```ts\nexport type WidthMode = "compact" | "comfortable" | "wide" | "full";\n```\n\n- 思考过程与工具步骤已合并进 `Worked for ...` 统一折叠条，不再出现孤立的复制按钮\n- 连续只读探查自动合并为子分组，展开清爽有序\n- 消息底部保留 **复制 / Fork**，已移除重新生成按钮',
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

  // 3. Completed turn with final report MUST auto-collapse into "Worked for 10m 15s"
  const trayHead = page.locator(".turnWorkHead");
  assert.equal(await trayHead.getAttribute("aria-expanded"), "false");
  assert.match(await trayHead.innerText(), /Worked for 10m 15s/);
  await page.screenshot({ path: "dist/qa/agent-worked-collapsed.png" });

  // 1 & 2. Expand "Worked for ..." -> thinking + merged explore group + edit + failed command + note all live inside!
  await trayHead.click();
  assert.equal(await trayHead.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".thinkStep").count(), 2);
  // Zero copy buttons inside thinking steps or work tray!
  assert.equal(
    await page.locator(".turnWorkTray button[aria-label='复制']").count(),
    0,
  );
  // Consecutive read steps merged into exploreSubGroup ("查阅了 2 项")
  assert.match(
    await page.locator(".exploreSubGroup").innerText(),
    /查阅了 2 项/,
  );
  await page.screenshot({ path: "dist/qa/agent-worked-expanded.png" });

  // 6. Final assistant message has Copy + Fork, and NO Regenerate ("重新生成")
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

  // Test clicking Fork creates a new branched conversation!
  await finalActions.locator("button[aria-label='Fork']").click();
  await page.locator(".toast").getByText("已从此处创建分支对话").waitFor();
  assert.match(await page.locator(".headline input").inputValue(), /^Fork · /);

  // 4. Open Antigravity-style 2-column Settings dialog & verify GPT OAuth, Computer Use, Storage Migration, and Appearance tabs
  await page.getByRole("button", { name: "模型设置" }).click();
  await page.locator(".settingsNav").waitFor();

  // Verify GPT OAuth login mode toggle + model chips
  await page.getByRole("button", { name: "ChatGPT / GPT 账号登录" }).click();
  await page.getByRole("button", { name: "使用 ChatGPT 账号登录" }).waitFor();
  await page.getByRole("button", { name: "gpt-5.3-codex" }).waitFor();
  await page.getByRole("button", { name: "自定义 API（OpenAI 兼容）" }).click();

  // Verify Computer Use section in Permissions tab
  await page.locator(".settingsNav button", { hasText: "权限与安全" }).click();
  await page.getByText("桌面键鼠与视觉自动化").waitFor();
  await page.getByText("OS 沙箱（需切换无沙箱）").waitFor();

  await page.locator(".settingsNav button", { hasText: "存储与迁移" }).click();
  await page.getByText("选择本机目录并迁移…").waitFor();
  await page.getByText("导出全部对话 (.json)").waitFor();
  await page.screenshot({ path: "dist/qa/agent-settings-storage.png" });
  await page.locator(".settingsNav button", { hasText: "外观与折叠" }).click();
  await page.getByText("对话内容区宽度").waitFor();
  await page.screenshot({ path: "dist/qa/agent-settings-appearance.png" });
  await page.getByRole("button", { name: "完成" }).click();

  assert.deepEqual(errors, []);
  console.log(
    "PASS Agent v2 + Web# 0.3.0 UX: Worked-for turn folding, merged reads, thinking without copy, Copy+Fork without regenerate, wider layout, 2-column settings with GPT OAuth, Computer Use, storage migration, and all 8 favicons",
  );
} finally {
  await browser.close();
}
