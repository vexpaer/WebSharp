import { chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdirSync } from "node:fs";

const executablePath = process.env.CHROME_PATH || undefined;
const browser = await chromium.launch(
  executablePath ? { executablePath } : { channel: "chromium" },
);
const errors = [];
mkdirSync("dist/qa", { recursive: true });

try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 860 },
  });
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack);
  });

  // In-memory mock workspace + Positron bridge to test full tool execution & Diff Drawer
  await page.addInitScript(() => {
    const files = {
      "C:\\demo\\app.ts": [
        'import { connect } from "@positron/sdk";',
        "",
        "export function greet(name: string) {",
        '  return "Hello " + name;',
        "}",
      ].join("\n"),
      "C:\\demo\\README.md": "# Demo Project\n",
    };

    const makeStreamBytes = (text) =>
      Array.from(new TextEncoder().encode(text));

    window.addEventListener("message", async (e) => {
      const q = e.data;
      if (q?.bridge !== "positron.request") return;
      const reply = (res) =>
        window.postMessage(
          { id: q.id, ...res, bridge: "positron.response" },
          "*",
        );

      if (q.op === "session.connect") {
        return reply({
          ok: true,
          result: {
            sessionId: "mock-sess",
            origin: "file:///agent.html",
            mode: "full",
            capabilities: ["fs", "process"],
          },
        });
      }
      if (q.op === "session.info") {
        return reply({
          ok: true,
          result: {
            origin: "file:///agent.html",
            mode: "full",
            capabilities: ["fs", "process"],
          },
        });
      }
      if (q.op === "fs.select") {
        return reply({ ok: true, result: { path: "C:\\demo" } });
      }
      if (q.op === "fs.list") {
        return reply({
          ok: true,
          result: {
            items: [
              { name: "app.ts", kind: "file", size: "120" },
              { name: "README.md", kind: "file", size: "16" },
            ],
          },
        });
      }
      if (q.op === "fs.read") {
        const text = files[q.params?.ref?.path] ?? "";
        return reply({
          ok: true,
          result: { data: makeStreamBytes(text) },
        });
      }
      if (q.op === "fs.write") {
        const p = q.params?.ref?.path;
        window.__writeTarget = p;
        return reply({ ok: true, result: { streamId: "w-1" } });
      }
      if (q.op === "process.shell") {
        const cmd = String(q.params?.command || "");
        window.__lastShellCmd = cmd;
        return reply({ ok: true, result: { id: "job-" + Math.random() } });
      }
      if (q.op === "job.wait") {
        const cmd = window.__lastShellCmd || "";
        const fail = cmd.includes("FAIL_TEST");
        return reply({
          ok: true,
          result: {
            id: q.params?.id,
            state: "exited",
            exitCode: fail ? 1 : 0,
            lifetime: "session",
            outputTruncated: false,
          },
        });
      }
      reply({ ok: true, result: {} });
    });
  });

  // Intercept @positron/sdk-level read/write/shell via a cleaner window.testMock?
  // Wait: let's check how web-sdk talks over window.postMessage — let's use real message format or test UI flows cleanly!
  await page.goto(
    pathToFileURL(resolve("release/Positron-Studio/agent.html")).href,
  );
  await page.locator(".composer textarea").waitFor();

  // Verify default theme is dark (Codex style)
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "dark",
  );
  await page.screenshot({ path: "dist/qa/agent-welcome-dark.png" });

  // Verify permission mode selector (Ask -> Auto -> Full Access)
  const permBtn = page.locator(".permBtn");
  await permBtn.waitFor();
  assert.match(await permBtn.innerText(), /Ask/);

  await permBtn.click();
  await page.locator(".permPopover").waitFor();
  await page.screenshot({ path: "dist/qa/agent-permission-popover.png" });
  await page.getByRole("menuitemradio", { name: /Auto/ }).click();
  assert.match(await permBtn.innerText(), /Auto/);

  await permBtn.click();
  await page.getByRole("menuitemradio", { name: /Full Access/ }).click();
  assert.match(await permBtn.innerText(), /Full Access/);

  // Test /mode slash command
  const textarea = page.locator(".composer textarea");
  await textarea.fill("/mode ask");
  await textarea.press("Enter");
  assert.match(await permBtn.innerText(), /Ask/);

  // Inject a realistic Codex-like multi-step conversation directly into IndexedDB to verify
  // ActivityGroup smart folding, error auto-expand, clickable edited file Diff Drawer,
  // compact node, thinking block, code block copy, smart scroll-to-bottom button, and Light/Dark themes!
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
      id: "codex-demo-thread",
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
            "帮我优化工具执行流，增加智能收起、独有图标，并跑一下测试看看结果。",
        },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({
                  command:
                    "cargo fmt --check && cargo clippy --workspace --locked --all-targets -- -D warnings",
                }),
              },
            },
            {
              id: "c2",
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
              id: "c3",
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
              id: "c4",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({
                  command: "pnpm test:studio",
                }),
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "c1",
          content:
            "Checking formatting...\nFinished clippy with 0 warnings\nexit 0",
          meta: {
            kind: "tool",
            toolName: "shell",
            args: {
              command:
                "cargo fmt --check && cargo clippy --workspace --locked --all-targets -- -D warnings",
            },
            ok: true,
            exitCode: 0,
            durationMs: 2430,
          },
        },
        {
          role: "tool",
          tool_call_id: "c2",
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
                "@@ -12,4 +12,12 @@\n import assert from 'node:assert/strict';\n-const timeout = 5000;\n-let ok = false;\n+const timeout = 9000;\n+const retries = 2;\n+let ok = true;\n+// smart fold verification\n+export function verifyTimeline() {\n+  return ok && retries > 0;\n+}",
            },
          },
        },
        {
          role: "tool",
          tool_call_id: "c3",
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
          tool_call_id: "c4",
          content:
            "PASS Agent SSE fixture\nPASS models, context usage, command menu\nexit 0",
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
          reasoning:
            "检查了失败日志路径，随后重新运行了完整的 Studio 回归测试，全部通过。现在再做一次最终打包和产物校验。",
          reasoningMs: 2800,
          content:
            "四个示例应用的回归测试都通过了，包括 `agent.html` 的工具折叠和 Diff 视图。我再核对安装包和构建产物，确保你拿到的是刚验证过的版本。",
        },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "c5",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({ command: "pnpm build:web" }),
              },
            },
            {
              id: "c6",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({
                  command: "Get-Item release/Positron-Studio.zip",
                }),
              },
            },
            {
              id: "c7",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({ command: "git status -s" }),
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "c5",
          content: "built in 1.57s\nexit 0",
          meta: {
            kind: "tool",
            toolName: "shell",
            args: { command: "pnpm build:web" },
            ok: true,
            exitCode: 0,
            durationMs: 1570,
          },
        },
        {
          role: "tool",
          tool_call_id: "c6",
          content: "Positron-Studio.zip 1.4MB\nexit 0",
          meta: {
            kind: "tool",
            toolName: "shell",
            args: { command: "Get-Item release/Positron-Studio.zip" },
            ok: true,
            exitCode: 0,
            durationMs: 90,
          },
        },
        {
          role: "tool",
          tool_call_id: "c7",
          content: "M examples/studio/agent.tsx\nexit 0",
          meta: {
            kind: "tool",
            toolName: "shell",
            args: { command: "git status -s" },
            ok: true,
            exitCode: 0,
            durationMs: 65,
          },
        },
        {
          role: "assistant",
          content:
            '已经完成 **Positron Agent** 的 Codex 体验升级，主要变更如下：\n\n```ts\nexport type PermissionMode = "ask" | "auto" | "full";\nconst mode: PermissionMode = "auto";\n```\n\n- 工具步骤自动归组并支持智能折叠，失败命令默认展开并标红\n- 新增 `Ask / Auto / Full Access` 三档权限控制\n- 支持点击文件名直接打开 Diff 面板审查或还原',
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
  await page.locator(".activityGroup").first().waitFor();

  // Verify smart folding behavior:
  // Group 1 has a failed command (c3), so it MUST be expanded by default
  const groups = page.locator(".activityGroup");
  assert.equal(await groups.count(), 2);
  assert.equal(
    await groups.nth(0).locator(".activityHead").getAttribute("aria-expanded"),
    "true",
  );
  // Group 2 has 3 successful commands, so it MUST auto-collapse by default!
  assert.equal(
    await groups.nth(1).locator(".activityHead").getAttribute("aria-expanded"),
    "false",
  );
  assert.match(
    await groups.nth(1).locator(".actLabel").innerText(),
    /运行了 3 条命令/,
  );

  // Verify compact node visible
  await page.getByText("上下文摘要", { exact: true }).waitFor();

  // Verify code block header + copy button
  await page.locator(".codeBlock .codeLang").getByText("ts").waitFor();

  // Capture Codex Dark Mode full conversation screenshot!
  await page.screenshot({ path: "dist/qa/agent-codex-dark.png" });

  // Test scrolling up -> floating ↓ button appears!
  await page.evaluate(() => {
    const el = document.querySelector(".messages");
    if (el) el.scrollTop = 0;
  });
  await page.locator(".scrollBottomBtn").waitFor();
  await page.screenshot({ path: "dist/qa/agent-scroll-btn.png" });
  await page.locator(".scrollBottomBtn").click();
  await page.locator(".scrollBottomBtn").waitFor({ state: "hidden" });

  // Click underlined edited filename -> opens Diff Drawer!
  await page.locator(".fileLink", { hasText: "local-html.mjs" }).click();
  await page.locator(".diffDrawer").waitFor();
  assert.match(await page.locator(".diffDrawer").innerText(), /\+10/);
  assert.match(await page.locator(".diffDrawer").innerText(), /-2/);
  await page.screenshot({ path: "dist/qa/agent-diff-drawer-dark.png" });

  // Toggle to Light Theme and capture screenshot!
  await page.getByRole("button", { name: "切换浅色主题" }).click();
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "light",
  );
  await page.screenshot({ path: "dist/qa/agent-codex-light.png" });

  // Switch back to Dark Theme and open Sidebar to verify search & groups
  await page.getByRole("button", { name: "切换深色主题" }).click();
  await page.locator(".diffDrawer button[aria-label='关闭变更面板']").click();
  await page.getByRole("button", { name: "历史对话" }).click();
  await page.locator(".pane .searchBox").waitFor();
  await page.screenshot({ path: "dist/qa/agent-sidebar-dark.png" });

  assert.deepEqual(errors, []);
  console.log(
    "PASS Agent Codex UX: smart folding, error highlight, unique icons, Ask/Auto/Full Access, Diff drawer, scroll button, dark/light themes, sidebar",
  );
} finally {
  await browser.close();
}
