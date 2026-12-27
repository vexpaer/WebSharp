import { createServer } from "node:http";
import { chromium } from "playwright";
import { enableTestLoopback } from "../tools/test-network.mjs";
import { contract, runtime, uuid } from "./runtime.mjs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const rt = await runtime();
let ctx,
  stop = false,
  pump;
try {
  const ext = join(rt.root, "extension");
  cpSync("dist/extension", ext, { recursive: true });
  const workerPath = join(ext, "worker.js");
  // The only replacement in this private test copy is native port discovery.
  // Carry real Host messages over an extension-origin-only channel to the
  // test runner. No Windows registration or interactive profile is changed.
  const adapter = () => {
    const channel = new BroadcastChannel("native-test");
    const callbacks = new Map();
    // Startup can ping the host before the dashboard exists. BroadcastChannel
    // drops messages sent before the other end subscribes.
    const listening = Promise.withResolvers();
    channel.onmessage = ({ data }) => {
      if (data.ready) listening.resolve();
      else callbacks.get(data.key)?.(data.reply);
    };
    channel.postMessage({ probe: true });
    const send = (data) =>
      listening.promise.then(() => channel.postMessage(data));
    chrome.runtime.connectNative = () => {
      const key = crypto.randomUUID();
      return {
        onMessage: { addListener: (fn) => callbacks.set(key, fn) },
        onDisconnect: { addListener() {} },
        postMessage: (q) => { if (q.op !== "manager.watch") return send({ key, q }); },
        disconnect: () => {
          callbacks.delete(key);
          send({ key });
        },
      };
    };
  };
  writeFileSync(
    workerPath,
    "(" + adapter.toString() + ")();\n" + readFileSync(workerPath, "utf8"),
  );
  let worker, ui, app, admin;
  async function start() {
    stop = false;
    ctx = await chromium.launchPersistentContext(
      join(rt.root, "test-profile"),
      {
        channel: "chromium",
        locale: "en-US",
        headless: true,
        ignoreDefaultArgs: ["--disable-extensions"],
        args: ["--load-extension=" + ext],
      },
    );
    ctx.setDefaultTimeout(8000);
    worker =
      ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
    ui = await ctx.newPage();
    await ui.addInitScript(() => {
      self.queue = [];
      self.relay = new BroadcastChannel("native-test");
      const ready = () => relay.postMessage({ ready: true });
      relay.onmessage = ({ data }) => (data.probe ? ready() : queue.push(data));
      ready();
    });
    await ui.goto(worker.url().replace("worker.js", "dashboard.html"));
    await ui.evaluate(() => chrome.storage.local.set({ lang: "en" }));
    const hosts = new Map();
    pump = (async () => {
      while (!stop) {
        const requests = await ui.evaluate(() => queue.splice(0));
        for (const { key, q } of requests) {
          if (!q) {
            hosts.get(key)?.close();
            hosts.delete(key);
            continue;
          }
          let reply;
          if (q.op === "hello") {
            hosts.set(
              key,
              await rt.host({ profile: q.profile, token: q.token }),
            );
            reply = { ...hosts.get(key).hello, id: q.id };
          } else reply = await hosts.get(key).call(q.op, q.params, q);
          await ui.evaluate(
            ({ key, reply }) => relay.postMessage({ key, reply }),
            {
              key,
              reply,
            },
          );
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    })();

    app = await ctx.newPage();
    let creds = {};
    for (let i = 0; i < 160; i++) {
      creds = await ui.evaluate(() =>
        chrome.storage.local.get(["profile", "token"]),
      );
      if (creds?.profile && creds?.token) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert(
      creds?.profile && creds?.token,
      "extension profile/token credentials were not initialized",
    );
    admin = await rt.host(creds);
  }
  await start();
  const sdkIife = readFileSync(
    "packages/web-sdk/dist/index.iife.js",
    "utf8",
  ).replace(/<\/script/gi, "<\\/script");
  const makeLocalFixtureHtml = (title) => `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="websharp" content="runtime"><title>${title}</title></head>
<body>
<div id="status">Connecting</div>
<textarea id="cmd"></textarea>
<button id="send" type="button">Send</button>
<div class="tool"><pre id="out"></pre></div>
<script>${sdkIife}</script>
<script>
let sess;
WebSharp.connect().then((s) => { sess = s; document.getElementById("status").textContent = "Connected"; }).catch(() => {});
document.getElementById("send").onclick = async () => {
  const raw = document.getElementById("cmd").value.trim();
  if (!raw.startsWith("/run ") || !sess) return;
  const job = await sess.process.shell({ shell: "powershell", command: raw.slice(5) });
  let out = "";
  const dec = new TextDecoder();
  for await (const e of job.output({ follow: true })) out += dec.decode(e.bytes, { stream: true });
  const info = await job.wait();
  document.getElementById("out").textContent = out + "\\nexit " + (info.exitCode ?? info.state);
};
</script>
</body>
</html>`;
  const pageFile = join(rt.root, "示例 agent.html");
  writeFileSync(pageFile, makeLocalFixtureHtml("Web# Local Test"));
  const origin = pathToFileURL(pageFile).href;

  const checkPanelStyle = async () => {
    const { menuSize, sizes, border, radius, buttonRadius } = await ui.evaluate(
      () => {
        const view = chrome.extension.getViews({ type: "popup" })[0];
        const panel = view.document.querySelector("main");
        const style = view.getComputedStyle(panel);
        const sample = document.createElement("span");
        sample.style.font = "menu";
        document.body.append(sample);
        const menuSize = getComputedStyle(sample).fontSize;
        sample.remove();
        const labels = panel.querySelectorAll(
          "h1, h2, b, p, .location, small, summary, button",
        );
        return {
          menuSize,
          sizes: [
            ...new Set(
              Array.from(labels, (el) => view.getComputedStyle(el).fontSize),
            ),
          ],
          border: style.borderWidth,
          radius: style.borderRadius,
          buttonRadius: parseFloat(
            view.getComputedStyle(panel.querySelector("button.primary"))
              .borderRadius,
          ),
        };
      },
    );
    assert.deepEqual(sizes, [menuSize]);
    assert.equal(border, "0px", "the browser already draws the popup frame");
    assert.equal(radius, "0px", "the surface must fill the native corners");
    assert(buttonRadius > 0 && buttonRadius <= 10);
  };

  const prompt = async (button, operation, source) => {
    // The Chrome toolbar panel lives outside the tab strip. Inspect its
    // same-extension view instead of opening a page or faking a decision.
    await ui.waitForFunction(
      () =>
        chrome.extension
          .getViews({ type: "popup" })
          .some((view) =>
            view.document.querySelector("main.consent[lang=en] button"),
          ),
      null,
      { polling: 50, timeout: 10000 },
    );
    await checkPanelStyle();
    const text = await ui.evaluate(
      () =>
        chrome.extension.getViews({ type: "popup" })[0].document.body.innerText,
    );
    assert.match(text, operation);
    if (source) {
      assert(text.includes(source));
      assert.ok(
        await ui.evaluate(
          () =>
            chrome.extension
              .getViews({ type: "popup" })[0]
              .document.querySelectorAll("main.consent p.warning").length === 1,
        ),
      );
      assert.match(text, /(?:Only this time|This session)[\s\S]*Always[\s\S]*Deny/);
      assert.doesNotMatch(text, /Free download/);
      assert.notEqual(
        await ui.evaluate(
          () =>
            chrome.extension.getViews({ type: "popup" })[0].document
              .activeElement.tagName,
        ),
        "BUTTON",
      );
    }
    if (text.includes("PowerShell")) assert.doesNotMatch(text, /Always/);
    assert.doesNotMatch(text, /fs\.|process\.|"ref"|Write-Output/);
    if (button === "dismiss") {
      await ui.evaluate(() =>
        chrome.extension.getViews({ type: "popup" })[0].close(),
      );
    } else
      assert(
        await ui.evaluate((label) => {
          const doc = chrome.extension.getViews({ type: "popup" })[0]?.document;
          const choice = Array.from(doc.querySelectorAll("button")).find(
            (b) => b.textContent === label,
          );
          choice?.click();
          return !!choice;
        }, button),
      );
    await ui.waitForFunction(
      () => !chrome.extension.getViews({ type: "popup" }).length,
      null,
      { polling: 50 },
    );
  };
  const ordinary = join(rt.root, "ordinary.html");
  writeFileSync(ordinary, "<!doctype html><title>Ordinary local page</title>");
  await app.goto(pathToFileURL(ordinary).href);
  await app.reload();
  const idle = (await admin.call("admin.status")).result;
  assert.deepEqual(idle.origins, []);
  assert.deepEqual(idle.grants, []);
  assert.deepEqual(idle.liveSessions, []);
  console.log("PASS ordinary HTML has no session or saved grant");

  // Render the production popup in an extension tab so Playwright can use
  // pointer events. Only pin the active-tab lookup to the original document.
  // Document identity, messages, status notifications and saves stay live.
  const probeFile = join(rt.root, "probed.html");
  const probeSource = "<!doctype html><title>Probe only</title>";
  writeFileSync(probeFile, probeSource);
  await app.goto(pathToFileURL(probeFile).href);
  await app.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
  const probed = await app.evaluate(() => WebSharp.probe({ timeoutMs: 5000 }));
  assert.equal(probed.hostConnected, true);
  assert.match(probed.grantOrigin, /^sha256:/);
  const target = await ui.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return { id: tab.id, url: tab.url };
  });
  assert.equal(target.url, app.url());
  const popup = await ctx.newPage();
  await popup.addInitScript((tab) => {
    chrome.tabs.query = async () => [tab];
  }, target);
  await popup.goto(worker.url().replace("worker.js", "popup.html"));
  const expandPermissions = () => popup.locator('[data-tile-id="permissions"] .ws-edge-btn').click();
  await expandPermissions();
  const policy = (value) => popup.locator(`.permission.system [data-policy="${value}"]`);
  writeFileSync(probeFile, "<title>Another document</title>");
  await policy("always").click();
  await popup.locator(".ws-popup-error").waitFor();
  assert.deepEqual((await admin.call("admin.status")).result.grants, []);
  assert.equal(await policy("ask").getAttribute("aria-pressed"), "true");
  writeFileSync(probeFile, probeSource);
  for (const value of ["deny", "always", "ask", "always"]) {
    await policy(value).click();
    await popup.locator(`.permission.system [data-policy="${value}"][aria-pressed=true]:enabled`).waitFor();
    assert.equal(await popup.locator(".ws-popup-error").count(), 0);
    const saved = (await admin.call("admin.status")).result;
    assert.equal(saved.liveSessions.length, 0);
    assert.equal(saved.grants.length, 1);
    assert.equal(saved.grants[0].origin, probed.grantOrigin);
    assert.equal(saved.grants[0].policies.system, value);
  }
  await popup.reload();
  await expandPermissions();
  await popup.locator(".permission.system [data-policy=always][aria-pressed=true]").waitFor();
  await popup.close();
  await app.bringToFront();
  assert.ok((await admin.call("grant.revoke", {}, { origin: probed.grantOrigin })).ok);
  console.log("PASS local probe, reject replacement, pointer clicks and popup persistence");

  await app.goto(origin);
  const connected = () => app.getByText(/^(已连接|Connected)$/).waitFor();
  await connected();

  const grants = async () => (await admin.call("admin.status")).result.grants;
  assert.deepEqual(await grants(), []);
  assert(!ctx.pages().some((p) => p.url().includes("/trust.html")));
  for (const invalid of [
    "file://server/share/page.html",
    "file:///C:/a.txt",
    "http://example.test",
    "null",
  ]) {
    assert.equal(
      (
        await admin.call(
          "grant.approve",
          { mode: "full" },
          { origin: invalid, doc: uuid() },
        )
      ).ok,
      false,
    );
  }
  const rejected = await app.evaluate(async (version) => {
    const send = (op, v) =>
      new Promise((resolve) => {
        const id = crypto.randomUUID();
        function receive(event) {
          if (
            event.data?.bridge === "websharp.response" &&
            event.data.id === id
          ) {
            removeEventListener("message", receive);
            resolve(event.data.error?.code);
          }
        }
        addEventListener("message", receive);
        postMessage(
          { bridge: "websharp.request", op, v, id, sessionId: "", params: {} },
          "/",
        );
      });
    return Promise.all([
      send("session.open", version - 1),
      send("admin.status", version),
      send("grant.approve", version),
      send("unknown", version),
    ]);
  }, contract.v.const);
  assert.deepEqual(rejected, [
    "VERSION_MISMATCH",
    "DENIED",
    "DENIED",
    "DENIED",
  ]);
  console.log(
    "PASS automatic session, management isolation, version check and no implicit grant",
  );
  const command = async () => {
    await app.locator("textarea").fill("/run Write-Output LocalHtmlTest");
    await app.getByRole("button", { name: /^(发送|Send)$/ }).click();
  };
  const once = prompt("Only this time", /PowerShell/);
  await command();
  await once;
  await app
    .locator(".tool pre")
    .filter({ hasText: /LocalHtmlTest\s+exit 0/ })
    .waitFor({ state: "attached" });
  assert.deepEqual(await grants(), []);
  assert.match(await ui.evaluate(() => chrome.action.getTitle({})), /额外权限/);
  const sdk = async () => {
    await app.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
    await app.evaluate(async () => {
      window.rt = await WebSharp.connect();
    });
  };
  // Test default sandbox workspace storage gating before enabling global access.
  async function enableGlobal(origin) {
    const reply = await admin.call(
      "grant.localAccess",
      { localAccess: "global" },
      { origin },
    );
    assert.ok(reply.ok, reply.error?.code);
  }
  await sdk();
  const appRef = { root: "app", path: "本地文件.txt" };
  const writeApp = prompt("Only this time", /Allow a sandboxed workspace folder\?/);
  await app.evaluate(async (ref) => {
    const writer = (await window.rt.fs.write(ref, { mode: "create" })).getWriter();
    await writer.write(new TextEncoder().encode("Local HTML · 读写"));
    await writer.close();
  }, appRef);
  await writeApp;
  assert.equal(
    await app.evaluate(
      async (ref) => new Response(await window.rt.fs.read(ref)).text(),
      appRef,
    ),
    "Local HTML · 读写",
  );
  assert.deepEqual(await grants(), []);
  // Reload resets session-only storage approval.
  await app.reload();
  await connected();
  await sdk();
  const readApp = () =>
    app.evaluate(
      async (ref) => new Response(await window.rt.fs.read(ref)).text(),
      appRef,
    );
  const dismissed = prompt("dismiss", /Allow a sandboxed workspace folder\?/);
  await assert.rejects(readApp(), /CANCELLED/);
  await dismissed;
  assert.deepEqual(await grants(), []);
  console.log("PASS workspace storage prompt and toolbar dismissal without grant");
  // No artificial delay between consecutive permission prompts, including popup teardown.
  const resolveTool = (tool) =>
    app.evaluate(async (t) => (await window.rt.environment.resolve(t)).available, tool);
  const pair = app.evaluate(async () => [
    (await window.rt.environment.resolve("cmd.exe")).available,
    (await window.rt.environment.resolve("cmd.exe")).available,
  ]);
  await prompt("Only this time", /cmd\.exe/);
  await prompt("Only this time", /cmd\.exe/);
  assert.deepEqual(await pair, [true, true]);
  console.log("PASS consecutive prompts without a pause");
  const allowStorage = prompt("Always", /Allow a sandboxed workspace folder\?/);
  assert.equal(await readApp(), "Local HTML · 读写");
  await allowStorage;
  const allowTool = prompt("Always", /cmd\.exe/);
  assert.equal(await resolveTool("cmd.exe"), true);
  await allowTool;
  const denyTool = prompt("Deny", /powershell\.exe/);
  await assert.rejects(resolveTool("powershell.exe"), /DENIED/);
  await denyTool;
  await app.reload();
  await connected();
  await sdk();
  assert.equal(await readApp(), "Local HTML · 读写");
  assert.equal(await resolveTool("cmd.exe"), true);
  await assert.rejects(resolveTool("powershell.exe"), /DENIED/);
  assert.equal(Object.keys((await grants())[0].rules).length, 3);
  console.log("PASS once, always, deny, exact parameters, reload and icon");
  stop = true;
  await pump;
  await ctx.close();
  await rt.restart();
  await start();
  await app.goto(origin);
  await connected();
  await sdk();
  assert.equal(await readApp(), "Local HTML · 读写");
  assert.equal(await resolveTool("cmd.exe"), true);
  await assert.rejects(resolveTool("powershell.exe"), /DENIED/);
  assert.equal(Object.keys((await grants())[0].rules).length, 3);
  console.log(
    "PASS persistent profile after closing browser and restarting supervisor",
  );
  const mode = async (mode) => {
    const answer = await ui.evaluate((m) => chrome.runtime.sendMessage(m), {
      op: "mode",
      mode,
      origin,
    });
    assert(answer.ok, JSON.stringify(answer));
    await app.waitForTimeout(300);
    await connected();
    await sdk();
    assert.equal(
      await app.evaluate(async () => (await window.rt.info()).mode),
      mode,
    );
  };
  await mode("full");
  assert.equal(await readApp(), "Local HTML · 读写");
  await mode("basic");
  assert.equal(Object.keys((await grants())[0].rules).length, 3);
  await ui.bringToFront();
  const reset = ui.getByRole("button", { name: "Reset Files and folders" });
  await reset.waitFor();
  assert.equal(await reset.count(), 1);
  await reset.click();
  await reset.waitFor({ state: "detached" });
  assert.equal(Object.keys((await grants())[0].rules).length, 2);
  await app.bringToFront();
  await app.reload();
  await connected();
  await sdk();
  const again = prompt("Deny", /Allow a sandboxed workspace folder\?/);
  await assert.rejects(readApp(), /DENIED/);
  await again;
  console.log("PASS settings full access, downgrade and category reset");
  const output = join(rt.root, "本地文件.txt");
  await enableGlobal(origin);
  await app.waitForTimeout(300);
  await connected();
  await sdk();
  await app.evaluate(async (path) => {
    const writer = (
      await window.rt.fs.write({ root: "host", path }, { mode: "create" })
    ).getWriter();
    await writer.write(new TextEncoder().encode("Local HTML · 全局"));
    await writer.close();
  }, output);
  assert.equal(readFileSync(output, "utf8"), "Local HTML · 全局");
  const other = await ctx.newPage();
  const secondFile = join(rt.root, "second.html");
  writeFileSync(secondFile, makeLocalFixtureHtml("Web# Local Second"));
  const second = pathToFileURL(secondFile).href;
  await other.goto(second);
  await other.getByText(/^(已连接|Connected)$/).waitFor();
  await other.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
  assert.equal(
    await other.evaluate(
      async (path) =>
        (await WebSharp.connect()).fs
          .read({ root: "host", path })
          .catch((e) => e.code),
      output,
    ),
    "SANDBOX_RESTRICTED",
  );
  const denied = prompt("Deny", /Allow a sandboxed workspace folder\?/);
  await assert.rejects(
    other.evaluate(async () => (await WebSharp.connect()).fs.requestStorage()),
    /DENIED/,
  );
  await denied;
  assert.equal((await grants()).find((g) => g.lastOrigin === second).mode, "basic");
  assert(
    (
      await ui.evaluate(
        (origin) =>
          chrome.runtime.sendMessage({ op: "mode", origin, mode: "blocked" }),
        second,
      )
    ).ok,
  );
  await other.reload();
  await other.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
  assert.equal(
    await other.evaluate(() => WebSharp.connect().catch((e) => e.code)),
    "DENIED",
  );
  assert.equal(
    (await grants()).find((g) => g.lastOrigin === second).mode,
    "blocked",
  );
  console.log("PASS independent paths and explicit site block");
  const https = await ctx.newPage();
  await enableTestLoopback(https, ["https://example.test"]);
  const httpsFixtureHtml = makeLocalFixtureHtml("Web# HTTPS Test");
  await https.route("https://example.test/**", (r) =>
    r.fulfill({
      contentType: "text/html; charset=utf-8",
      body: httpsFixtureHtml,
    }),
  );
  await https.goto("https://example.test/one");
  await https.getByText(/^(已连接|Connected)$/).waitFor();
  await https.goto("https://example.test/two");
  await https.getByText(/^(已连接|Connected)$/).waitFor();
  assert(!(await grants()).some((g) => g.origin === "https://example.test"));
  console.log("PASS HTTPS automatic connection and same-site revisit");
  await https.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
  await https.evaluate(async () => {
    window.rt = await WebSharp.connect();
  });
  const example = "https://example.test";
  // A fresh website has controls before it has any stored decisions.
  for (const lang of ["zh", "en"]) {
    await ui.evaluate(async (lang) => {
      await chrome.storage.local.set({ lang });
      await chrome.action.openPopup();
    }, lang);
    await ui.waitForFunction(
      (lang) => {
        const doc = chrome.extension.getViews({ type: "popup" })[0]?.document;
        return (
          doc?.documentElement.lang === lang &&
          !!doc.querySelector('[data-tile-id="permissions"] .ws-edge-btn')
        );
      },
      lang,
      { polling: 50 },
    );
    const frame = await ui.evaluate(() => {
      const view = chrome.extension.getViews({ type: "popup" })[0];
      const root = view.document.querySelector(".popup");
      const body = view.document.querySelector(".ws-pop-body");
      const style = view.getComputedStyle(root);
      return {
        border: style.borderWidth,
        radius: style.borderRadius,
        width: root.scrollWidth - root.clientWidth,
        height: root.scrollHeight - root.clientHeight,
        bodyHeight: body ? body.scrollHeight - body.clientHeight : 0,
      };
    });
    assert.equal(frame.border, "0px", "the browser already draws the popup frame");
    assert.ok(parseFloat(frame.radius) > 0, "rounded popup surface");
    assert.equal(frame.width, 0, "popup width");
    assert.equal(frame.height, 0, "popup shell should fit without overflow");
    assert.equal(frame.bodyHeight, 0, "default modular popup tiles should fit");
    await ui.evaluate(() => {
      chrome.extension
        .getViews({ type: "popup" })[0]
        .document.querySelector('[data-tile-id="permissions"] .ws-edge-btn')
        .click();
    });
    await ui.waitForFunction(
      () => {
        const doc = chrome.extension.getViews({ type: "popup" })[0]?.document;
        return doc?.querySelectorAll(".permission [data-policy]").length === 24;
      },
      null,
      { polling: 50 },
    );
    const panel = await ui.evaluate(() => {
      const doc = chrome.extension.getViews({ type: "popup" })[0].document;
      const root = doc.querySelector(".popup");
      return {
        bulk: doc.querySelectorAll(".ws-slash-pill:not(.ws-category-pill)").length,
        selected: doc.querySelectorAll(".permission [data-policy][aria-pressed=true]").length,
        choices: [...doc.querySelectorAll(".permission.system [data-policy]")].map(el => el.textContent),
        rows: [...doc.querySelectorAll(".permission summary b")].map(
          (el) => el.textContent,
        ),
        width: root.scrollWidth - root.clientWidth,
        height: root.scrollHeight - root.clientHeight,
      };
    });
    assert.equal(panel.bulk, 0);
    assert.equal(panel.selected, 8);
    assert.deepEqual(panel.choices, lang === "zh" ? ["禁用", "规则", "始终允许"] : ["Block", "By rule", "Always allow"]);
    assert.equal(panel.width, 0, "expanded popup width");
    assert.equal(panel.height, 0, "expanded popup shell height");
    if (lang === "zh") {
      assert.deepEqual(panel.rows, [
        "文件与文件夹",
        "文件活动监控",
        "终端",
        "运行应用程序",
        "后台运行",
        "网络连接",
        "系统信息",
        "任务管理",
      ]);
      await ui.evaluate(() =>
        chrome.extension.getViews({ type: "popup" })[0].close(),
      );
      await ui.waitForFunction(
        () => !chrome.extension.getViews({ type: "popup" }).length,
      );
    }
  }
  for (const value of ["deny", "always", "ask", "deny"]) {
    await ui.evaluate((value) => {
      const doc = chrome.extension.getViews({ type: "popup" })[0].document;
      doc.querySelector(`.system [data-policy=${value}]`).click();
    }, value);
    await ui.waitForFunction((value) => {
      const doc = chrome.extension.getViews({ type: "popup" })[0]?.document;
      return doc?.querySelector(`.system [data-policy=${value}][aria-pressed=true]:enabled`);
    }, value, { polling: 50 });
    assert.equal((await grants()).find(g => g.origin === example).policies.system, value);
  }
  await ui.evaluate(() =>
    chrome.extension.getViews({ type: "popup" })[0].close(),
  );
  assert.equal(
    await https.evaluate(() =>
      window.rt.system.snapshot().catch((e) => e.code),
    ),
    "DENIED",
  );
  await ui.bringToFront();
  await ui.getByRole("button", { name: "By permission", exact: true }).click();
  await ui.locator(".nav-item.system").click();
  const row = ui
    .locator(".permission.system")
    .filter({ hasText: "example.test" });
  await row.locator("[data-policy=deny][aria-pressed=true]").waitFor();
  await row.locator("[data-policy=always]").click();
  await row.locator("[data-policy=always][aria-pressed=true]").waitFor();
  await row.locator("[data-policy=ask]").click();
  await row.locator("[data-policy=ask][aria-pressed=true]").waitFor();
  await row.locator("summary").click();
  await row.getByRole("combobox").selectOption("metrics");
  await row.locator("summary").getByText("Allow device activity").waitFor();
  await https.bringToFront();
  const policyReview = prompt("Keep for page", /Identity uncertain[\s\S]*System information/);
  assert.equal(
    await https.evaluate(
      async () => typeof (await window.rt.system.snapshot()).cpu.usage,
    ),
    "number",
  );
  await policyReview;
  await ui.bringToFront();
  await row.getByRole("button", { name: "All site permissions" }).click();
  assert.equal(await ui.locator(".permission [data-policy]").count(), 24);
  assert.equal(await ui.locator(".ws-slash-pill:not(.ws-category-pill) button").count(), 3);
  const input = ui.getByRole("textbox", { name: "Search or add a website" });
  await input.fill("https://new.test/path");
  await input.press("Enter");
  await ui.getByRole("heading", { name: "new.test" }).waitFor();
  assert(!(await grants()).some((g) => g.origin === "https://new.test"));
  await ui.locator(".permission.terminal [data-policy=deny]").click();
  await ui.locator(".permission.terminal [data-policy=deny][aria-pressed=true]").waitFor();
  assert.equal(
    (await grants()).find((g) => g.origin === "https://new.test").policies
      .terminal,
    "deny",
  );
  console.log(
    "PASS popup, website and category views, live block, scoped allowance and preconfiguration",
  );
  await https.bringToFront();
  await enableGlobal(example);
  await https.evaluate(async () => {
    window.rt = await WebSharp.connect();
  });
  const confirmRisk = prompt("Keep for page", /Identity uncertain[\s\S]*System information[\s\S]*Global access is active/);
  await https.evaluate(()=>window.rt.system.snapshot());
  await confirmRisk;
  console.log("PASS unverified HTTPS document reviews previous access before use");
  const uncommitted = join(rt.root, "uncommitted.txt");
  await https.evaluate(async (path) => {
    window.upload = (
      await window.rt.fs.write({ root: "host", path }, { mode: "create" })
    ).getWriter();
    await window.upload.write(new TextEncoder().encode("test"));
  }, uncommitted);
  for (const policy of ["deny", "ask"]) {
    assert(
      (
        await ui.evaluate((m) => chrome.runtime.sendMessage(m), {
          op: "policy",
          origin: example,
          category: "files",
          policy,
        })
      ).ok,
    );
  }
  await assert.rejects(https.evaluate(() => window.upload.close()));
  assert.throws(() => readFileSync(uncommitted), { code: "ENOENT" });
  assert.equal(
    await https.evaluate(
      async () => typeof (await window.rt.system.snapshot()).cpu.usage,
    ),
    "number",
  );
  console.log(
    "PASS in-flight write cannot commit after revoke and re-enable, other categories stay available",
  );

  const declineBackground = prompt(
    "Deny",
    /PowerShell command in the background/,
  );
  assert.equal(
    await https.evaluate(() =>
      window.rt.process
        .shell({
          shell: "powershell",
          command: "Write-Output hello",
          lifetime: "persistent",
        })
        .catch((e) => e.code),
    ),
    "DENIED",
  );
  await declineBackground;

  const runInBackground = prompt(
    "Only this time",
    /PowerShell command in the background/,
  );
  const task = await https.evaluate(
    async () =>
      (
        await window.rt.process.shell({
          shell: "powershell",
          command: "Start-Sleep -Seconds 60",
          lifetime: "persistent",
        })
      ).id,
  );
  await runInBackground;
  const state = async () =>
    (await admin.call("admin.status")).result.jobs.find((j) => j.id === task)
      .state;
  await ui.bringToFront();
  await ui.getByRole("button", { name: "By permission", exact: true }).click();
  await ui.locator(".nav-item.background").click();
  const backgroundRow = ui
    .locator(".permission.background")
    .filter({ hasText: "example.test" });
  await backgroundRow.getByText(/1 running/).waitFor();
  for (const stop of [false, true]) {
    const dialog = ui.waitForEvent("dialog").then(async (d) => {
      const message = d.message();
      if (stop) await d.accept();
      else await d.dismiss();
      assert.match(message, /stop this site's background tasks/);
    });
    await backgroundRow.locator("[data-policy=deny]").click();
    await dialog;
    await backgroundRow
      .locator(stop ? "[data-policy=deny][aria-pressed=true]" : "[data-policy=ask][aria-pressed=true]:enabled")
      .waitFor();
    assert.equal((await state()) === "running", !stop);
  }
  await ui.getByRole("button", { name: "By website", exact: true }).click();
  await https.bringToFront();
  console.log("PASS background policy confirms before stopping active tasks");
  const requests = [];
  let pendingResponse;
  const server = createServer((req, res) => {
    requests.push([req.method, req.url]);
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "/unexpected" });
      return res.end();
    }
    res.setHeader("Content-Type", "text/plain");
    if (req.url === "/stream") {
      pendingResponse = res;
      res.write("first");
      return;
    }
    res.end("network ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = "http://127.0.0.1:" + server.address().port;
    const fetchLocal = (path, options) =>
      https.evaluate(
        async ([url, options]) => {
          try {
            return await (await window.rt.network.fetch(url, options)).text();
          } catch (e) {
            return e.code;
          }
        },
        [base + path, options],
      );
    const rememberNetwork = prompt(
      "Always",
      /Get data from this address[\s\S]*127\.0\.0\.1:\d+\/health/,
    );
    assert.equal(await fetchLocal("/health"), "network ok");
    await rememberNetwork;
    assert.equal(await fetchLocal("/health"), "network ok");
    const changeMethod = prompt("Deny", /Send data to this address/);
    assert.equal(
      await fetchLocal("/health", {
        method: "POST",
        body: "private-body",
        bearer: "private-key",
      }),
      "DENIED",
    );
    await changeMethod;
    assert.doesNotMatch(
      JSON.stringify(await grants()),
      /private-body|private-key/,
    );
    const changePath = prompt("Only this time", /Get data from this address/);
    // The network policy explicitly rejects redirects by default.
    const [redirect] = await Promise.all([fetchLocal("/redirect"), changePath]);
    assert.equal(redirect, "DENIED");
    const stream = prompt("Only this time", /Get data from this address/);
    assert.equal(
      await https.evaluate(async (url) => {
        const response = await window.rt.network.fetch(url);
        window.reader = response.body.getReader();
        return new TextDecoder().decode((await window.reader.read()).value);
      }, base + "/stream"),
      "first",
    );
    await stream;
    for (const policy of ["deny", "ask"]) {
      assert(
        (
          await ui.evaluate((m) => chrome.runtime.sendMessage(m), {
            op: "policy",
            origin: example,
            category: "network",
            policy,
          })
        ).ok,
      );
      if (policy === "deny")
        assert.equal(await fetchLocal("/health"), "DENIED");
    }
    pendingResponse.end("after revocation");
    await assert.rejects(
      https.evaluate(() => window.reader.read()),
      /REVOKED/,
    );
    const freshNetwork = prompt("Deny", /Get data from this address/);
    assert.equal(await fetchLocal("/health"), "DENIED");
    await freshNetwork;
    assert.deepEqual(requests, [
      ["GET", "/health"],
      ["GET", "/health"],
      ["GET", "/redirect"],
      ["GET", "/stream"],
    ]);
    console.log(
      "PASS background prompt, exact network scope, no redirect, denial and reset",
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }

  // A review decision belongs to one document. Dismissing or declining must
  // never promote saved access. Starting fresh must restore the sandbox.
  for (const choice of ["dismiss", "Deny", "Ask again", "Keep for page"]) {
    await https.reload();
    await https.getByText(/^(已连接|Connected)$/).waitFor();
    const reviewing = prompt(choice,/Identity uncertain[\s\S]*Keep for page/);
    const request = https.evaluate(async fresh => {
      try {
        if (fresh) await sess.fs.stat({root:"host",path:"C:\\Windows"});
        else await sess.system.snapshot();
        return "ok";
      } catch(e) {return e.code;}
    },choice==="Ask again");
    await reviewing;
    const result=await request;
    if (choice === "dismiss") assert.equal(result,"CANCELLED");
    if (choice === "Deny") assert.equal(result,"DENIED");
    if (choice === "Ask again") assert.equal(result,"SANDBOX_RESTRICTED");
    if (choice === "Keep for page") assert.equal(result,"ok");
  }
  console.log("PASS document review dismiss, decline, fresh sandbox, retained permissions");

  const invalid=await ctx.newPage();
  const damaged=join(rt.root,"invalid.html");
  writeFileSync(damaged,makeLocalFixtureHtml("invalid")+"\n<!-- websharp-sig:v1 invalid -->\n");
  const blocked=prompt("Close",/Invalid signature[\s\S]*Connection blocked/);
  await invalid.goto(pathToFileURL(damaged).href);
  await blocked;
  assert.equal(await invalid.evaluate(()=>WebSharp.connect().catch(e=>e.code)),"SIGNATURE_INVALID");
  await invalid.close();
  console.log("PASS invalid signature is blocked with a notice, no approval option");

  // Two unrelated pages using just the public SDK, with a deliberately
  // misleading button. Only the extension describes the sensitive global request.
  const site = await ctx.newPage();
  await site.route(/^https:\/\/[a-z]+\.picker\.test(:8443)?\//, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<button>Free download</button><output></output>",
    }),
  );
  async function openSite(host) {
    await site.goto("https://" + host + "/");
    await site.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
    await site.evaluate(async () => {
      const rt = await WebSharp.connect();
      window.rt = rt;
      document.querySelector("button").onclick = async () => {
        const output = document.querySelector("output");
        output.textContent = "";
        try {
          const res = await rt.access.requestGlobal();
          output.textContent = "GLOBAL:" + res.localAccess;
        } catch (e) {
          output.textContent = e.code;
        }
      };
    });
  }
  async function askGlobal(result, choice, title, host) {
    await site.getByRole("button").click();
    if (choice) await prompt(choice, title, host);
    await site.getByText(result, { exact: true }).waitFor();
  }
  const first = "alpha.picker.test:8443";
  const secondSite = "beta.picker.test";
  await openSite(first);
  const globalTitle = /Sensitive permission[\s\S]*Allow global access \(disable sandbox\)\?/;
  await askGlobal("CANCELLED", "dismiss", globalTitle, first);
  assert(!(await grants()).some((g) => g.origin.includes(first)));
  await askGlobal("DENIED", "Deny", globalTitle, first);
  await askGlobal("DENIED");
  await openSite(secondSite);
  await askGlobal("CANCELLED", "dismiss", globalTitle, secondSite);
  await askGlobal("GLOBAL:global", "This session", globalTitle, secondSite);
  assert.equal(
    await site.evaluate(async () => (await window.rt.info()).localAccess),
    "global",
  );
  assert(!(await grants()).some((g) => g.origin.includes(secondSite)));
  await ui.bringToFront();
  await input.fill("https://" + first);
  await input.press("Enter");
  await ui.getByRole("heading", { name: first }).waitFor();
  const noneRadio = ui.getByRole("radio", { name: /^No access/ });
  await noneRadio.click();
  await ui.locator("[role=radio][aria-checked=true]", { hasText: /^No access/ }).waitFor();
  await site.bringToFront();
  await openSite(first);
  assert.equal(
    await site.evaluate(() => window.rt.fs.requestStorage().catch((e) => e.code)),
    "DENIED",
  );
  await ui.bringToFront();
  await ui.getByRole("radio", { name: /^Sandboxed/ }).click();
  await ui.locator("[role=radio][aria-checked=true]", { hasText: /^Sandboxed/ }).waitFor();
  await site.bringToFront();
  await openSite(first);
  await askGlobal("CANCELLED", "dismiss", globalTitle, first);
  console.log(
    "PASS sensitive global access prompt, verified origins, cancel, remembered denial, 3-tier radio control and isolation",
  );
  // The path may be identical while the two open documents have different bytes.
  const sharedPath = join(rt.root, "versions.html");
  const sharedUrl = pathToFileURL(sharedPath).href;
  const versions = [];
  for (const name of ["First version", "Second version"]) {
    writeFileSync(sharedPath, makeLocalFixtureHtml(name));
    const id = (
      await admin.call(
        "grant.approve",
        { mode: "basic" },
        { origin: sharedUrl },
      )
    ).result.origin;
    const page = await ctx.newPage();
    await page.goto(sharedUrl);
    await page.getByText(/^(已连接|Connected)$/).waitFor();
    const tabId = await ui.evaluate(
      async () =>
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id,
    );
    versions.push({ id, page, tabId });
  }
  await ui.bringToFront();
  await input.fill("versions.html");
  const rows = ui
    .locator("button.nav-item")
    .filter({ hasText: "versions.html" });
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(), 2);
  for (const v of versions) {
    const presence = await ui.evaluate(
      (tabId) => chrome.runtime.sendMessage({ op: "tab.status", tabId }),
      v.tabId,
    );
    assert.equal(presence.result.grantOrigin, v.id);
    const short = v.id.slice(7, 15);
    await rows.filter({ hasText: short }).click();
    await ui.getByRole("heading", { name: new RegExp(short) }).waitFor();
  }
  await ui.evaluate(
    (origin) => chrome.runtime.sendMessage({ op: "revoke", origin }),
    versions[0].id,
  );
  assert((await grants()).some((g) => g.origin === versions[1].id));
  assert(!(await grants()).some((g) => g.origin === versions[0].id));
  console.log(
    "PASS same path, two versions, tab-specific identity and independent revocation",
  );
} finally {
  stop = true;
  await pump;
  await ctx?.close();
  await rt.close();
}
