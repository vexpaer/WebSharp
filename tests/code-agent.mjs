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
  const p = await browser.newPage({
    viewport: { width: 1360, height: 850 },
    locale: "zh-CN",
  });
  p.setDefaultTimeout(7000);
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
  let swarmToolOffered = false;
  let subagentToolOffered = false;
  let swarmWorkersSeen = 0;
  let subagentRunSeen = false;
  await a.route("http://127.0.0.1:34567/**", async (r) => {
    if (r.request().url().endsWith("/v1/models"))
      return r.fulfill({
        json: { data: [{ id: "demo", context_window: 8000 }, { id: "other" }] },
      });
    calls++;
    assert(r.request().url().endsWith("/v1/chat/completions"));
    const req = r.request().postDataJSON();
    const sys = String(req.messages[0]?.content || "");
    const lastMsg = req.messages[req.messages.length - 1];
    const toolNames = (req.tools || []).map((t) => t?.function?.name);
    if (toolNames.includes("swarm")) swarmToolOffered = true;
    if (toolNames.includes("subagent")) subagentToolOffered = true;

    // Swarm worker requests
    if (sys.includes("You are Swarm Worker @")) {
      swarmWorkersSeen++;
      return r.fulfill({
        json: {
          choices: [
            {
              message: {
                content: `worker-report-${swarmWorkersSeen}`,
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        },
      });
    }

    // Subagent request
    if (sys.includes("You are a focused Subagent")) {
      subagentRunSeen = true;
      return r.fulfill({
        json: {
          choices: [{ message: { content: "subagent-finding-ok" } }],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        },
      });
    }

    // Compact summary call
    if (
      req.messages.some((m) =>
        String(m.content || "").includes("Compress the conversation above"),
      )
    ) {
      return r.fulfill({
        json: {
          choices: [{ message: { content: "compact-summary-ok" } }],
          usage: { prompt_tokens: 180, completion_tokens: 40, total_tokens: 220 },
        },
      });
    }

    assert(sys.includes("goal test"), "System prompt should include active goal");

    // Coordinator first turn for /swarm compare -> invoke swarm title + sharded add
    if (
      lastMsg?.role === "user" &&
      String(lastMsg.content || "").includes("compare") &&
      toolNames.includes("swarm")
    ) {
      return r.fulfill({
        json: {
          choices: [
            {
              message: {
                content: "正在启动两位蜂群成员并行对比方案…",
                tool_calls: [
                  {
                    id: "sw-1",
                    type: "function",
                    function: {
                      name: "swarm",
                      arguments: JSON.stringify({
                        action: "title",
                        title: "Scheme Comparison",
                      }),
                    },
                  },
                  {
                    id: "sw-2",
                    type: "function",
                    function: {
                      name: "swarm",
                      arguments: JSON.stringify({
                        action: "add",
                        name: "analyst",
                        role: "Option Analyst",
                        brief: "Evaluate assigned option",
                        tasks: ["Option A", "Option B"],
                        read_only: true,
                      }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 260, completion_tokens: 80, total_tokens: 340 },
        },
      });
    }

    // Coordinator turn after swarm tool results -> final synthesis
    if (lastMsg?.role === "tool" && toolNames.includes("swarm")) {
      return r.fulfill({
        json: {
          choices: [
            {
              message: {
                content: "swarm-final-synthesis",
              },
            },
          ],
          usage: { prompt_tokens: 400, completion_tokens: 60, total_tokens: 460 },
        },
      });
    }

    // Subagent trigger turn
    if (
      lastMsg?.role === "user" &&
      String(lastMsg.content || "").includes("spawn-sub")
    ) {
      return r.fulfill({
        json: {
          choices: [
            {
              message: {
                content: "正在分派子 Agent 调研…",
                tool_calls: [
                  {
                    id: "sub-1",
                    type: "function",
                    function: {
                      name: "subagent",
                      arguments: JSON.stringify({
                        role: "Research Helper",
                        prompt: "Check module boundaries",
                        read_only: true,
                      }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 220, completion_tokens: 40, total_tokens: 260 },
        },
      });
    }

    if (lastMsg?.role === "tool") {
      return r.fulfill({
        json: {
          choices: [{ message: { content: "subagent-turn-done" } }],
          usage: { prompt_tokens: 310, completion_tokens: 40, total_tokens: 350 },
        },
      });
    }

    await r.fulfill({
      json: {
        choices: [{ message: { content: "answer-" + calls } }],
        usage: { prompt_tokens: 380, completion_tokens: 44, total_tokens: 424 },
      },
    });
  });
  await button(a, "模型设置");
  await a.locator("dialog input").first().fill("http://127.0.0.1:34567");
  await button(a, "获取上游模型");
  await a.locator("dialog select").first().waitFor();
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

  // Test subagent delegation tool
  await send("spawn-sub");
  await a.getByText("subagent-turn-done", { exact: true }).waitFor();
  assert.equal(subagentToolOffered, true, "subagent tool should be offered");
  assert.equal(subagentRunSeen, true, "subagent child loop should execute");

  // Test Antigravity Swarm Mode (/swarm compare)
  await send("/swarm compare");
  await a.getByText("swarm-final-synthesis", { exact: true }).waitFor();
  assert.equal(swarmToolOffered, true, "swarm tool should be offered in /swarm mode");
  assert.equal(swarmWorkersSeen, 2, "sharded swarm should spawn 2 parallel workers");
  // Right inspector should auto-open to Swarm / Agents panel showing both workers
  await a.locator(".rightSidebar").waitFor();
  await a.locator(".rightSidebar .agentName", { hasText: "@analyst-1" }).waitFor();
  await a.locator(".rightSidebar .agentName", { hasText: "@analyst-2" }).waitFor();
  await a.screenshot({ path: "dist/qa/agent-swarm-sidebar.png" });

  await send("/compact");
  await a.getByText("上下文摘要", { exact: true }).waitFor();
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
    "PASS models, context usage, command menu, goal, subagent tool, AGY /swarm mode, compact, new and delete through last conversation",
  );
} finally {
  await browser.close();
}
