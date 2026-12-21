import { chromium } from "playwright";
import { runtime, uuid } from "./runtime.mjs";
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
    channel.onmessage = ({ data }) => callbacks.get(data.key)?.(data.reply);
    chrome.runtime.connectNative = () => {
      const key = crypto.randomUUID();
      return {
        onMessage: { addListener: (fn) => callbacks.set(key, fn) },
        onDisconnect: { addListener() {} },
        postMessage: (q) => channel.postMessage({ key, q }),
        disconnect: () => {
          callbacks.delete(key);
          channel.postMessage({ key });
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
    ctx = await chromium.launchPersistentContext(join(rt.root, "profile"), {
      channel: "chromium",
      locale: "en-US",
      headless: true,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: ["--load-extension=" + ext],
    });
    ctx.setDefaultTimeout(8000);
    worker =
      ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
    ui = await ctx.newPage();
    await ui.addInitScript(() => {
      self.queue = [];
      self.relay = new BroadcastChannel("native-test");
      relay.onmessage = ({ data }) => queue.push(data);
    });
    await ui.goto(worker.url().replace("worker.js", "dashboard.html"));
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
            reply = { id: q.id, ok: true, result: { major: 1 } };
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
    admin = await rt.host(
      await ui.evaluate(() => chrome.storage.local.get(["profile", "token"])),
    );
  }
  await start();
  const pageFile = join(rt.root, "示例 agent.html");
  cpSync(resolve("release/Positron-Studio/agent.html"), pageFile);
  const origin = pathToFileURL(pageFile).href;

  const prompt = async (button, operation) => {
    const w = await ctx.waitForEvent("page", { timeout: 10000 });
    try {
      await w.getByRole("button", { name: button, exact: true }).waitFor();
      if (operation)
        assert.match(await w.locator("main").innerText(), operation);
      await w.getByRole("button", { name: button, exact: true }).click();
      if (!w.isClosed()) await w.waitForEvent("close");
    } catch (e) {
      if (!w.isClosed()) {
        console.log(await w.locator("body").innerText());
        throw e;
      }
    }
  };
  const connectPrompt = prompt("Allow access");
  await app.goto(origin);
  await connectPrompt;
  const connected = () => app.getByText("已连接", { exact: true }).waitFor();
  await connected();

  const grants = async () => (await admin.call("admin.status")).result.grants;
  const grant = (await grants()).find((x) => x.origin === origin);
  assert(grant?.remember && grant.mode === "basic");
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
          { mode: "full", remember: true },
          { origin: invalid, doc: uuid() },
        )
      ).ok,
      false,
    );
  }
  assert.equal(
    (
      await admin.call(
        "session.open",
        {},
        { origin: origin.replace("agent", "other"), doc: grant.doc },
      )
    ).error.code,
    "AUTH_REQUIRED",
  );
  console.log("PASS automatic basic connection + path isolation");
  const command = async () => {
    await app.locator("textarea").fill("/run Write-Output LocalHtmlTest");
    await app.getByRole("button", { name: "发送", exact: true }).click();
  };
  const once = prompt("Only this time", /Write-Output LocalHtmlTest/);
  await command();
  await once;
  await app
    .locator(".tool pre")
    .filter({ hasText: /LocalHtmlTest\s+exit 0/ })
    .waitFor({ state: "attached" });
  assert.equal((await grants())[0].rules, undefined);
  assert.match(await ui.evaluate(() => chrome.action.getTitle({})), /额外权限/);
  const sdk = async () => {
    await app.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
    await app.evaluate(async () => {
      window.rt = await Positron.connect();
    });
  };
  await sdk();
  const output = join(rt.root, "本地文件.txt");
  const write = prompt("Only this time", /fs.write.open/);
  await app.evaluate(async (path) => {
    const writer = (
      await window.rt.fs.write({ path }, { mode: "create" })
    ).getWriter();
    await writer.write(new TextEncoder().encode("Local HTML · 读写"));
    await writer.close();
  }, output);
  await write;
  const read = (path) =>
    app.evaluate(
      async (path) => new Response(await window.rt.fs.read({ path })).text(),
      path,
    );
  const allow = prompt("Always", /fs.read.open/);
  assert.equal(await read(output), "Local HTML · 读写");
  await allow;
  assert.equal(readFileSync(output, "utf8"), "Local HTML · 读写");
  const deny = prompt("Deny", /different/);
  await assert.rejects(read(output + "different"), /DENIED/);
  await deny;
  await app.reload();
  await connected();
  await sdk();
  assert.equal(await read(output), "Local HTML · 读写");
  await assert.rejects(read(output + "different"), /DENIED/);
  assert.equal(Object.keys((await grants())[0].rules).length, 2);
  console.log("PASS once, always, deny, exact parameters, reload and icon");
  stop = true;
  await pump;
  await ctx.close();
  await rt.restart();
  await start();
  await app.goto(origin);
  await connected();
  await sdk();
  assert.equal(await read(output), "Local HTML · 读写");
  await assert.rejects(read(output + "different"), /DENIED/);
  assert.equal(Object.keys((await grants())[0].rules).length, 2);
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
  assert.equal(await read(output), "Local HTML · 读写");
  await mode("basic");
  const rules = (await grants())[0].rules;
  assert.equal(Object.keys(rules).length, 2);
  const key = Object.keys(rules).find((k) => rules[k].decision === "always");
  assert(
    (
      await ui.evaluate((m) => chrome.runtime.sendMessage(m), {
        op: "reset",
        origin,
        key,
      })
    ).ok,
  );
  assert.equal(Object.keys((await grants())[0].rules).length, 1);
  const again = prompt("Deny", /fs.read.open/);
  await assert.rejects(read(output), /DENIED/);
  await again;
  console.log("PASS settings full access, downgrade and rule reset");
  const other = await ctx.newPage();
  const rejected = prompt("Deny");
  const second = pathToFileURL(
    resolve("release/Positron-Studio/word.html"),
  ).href;
  await other.goto(second);
  await rejected;
  await other.reload();
  await other.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
  assert.equal(
    await other.evaluate(() => Positron.connect().catch((e) => e.code)),
    "DENIED",
  );
  assert.equal(
    (await grants()).find((g) => g.origin === second).mode,
    "blocked",
  );
  console.log("PASS first use denied, no repeated prompt");
  const https = await ctx.newPage();
  await https.route("https://example.test/**", (r) =>
    r.fulfill({ path: resolve("release/Positron-Studio/ppt.html") }),
  );
  const allowSite = prompt("Allow access", /example\.test/);
  await https.goto("https://example.test/one");
  await allowSite;
  await https.getByText("已连接", { exact: true }).waitFor();
  await https.goto("https://example.test/two");
  await https.getByText("已连接", { exact: true }).waitFor();
  assert.equal(
    (await grants()).find((g) => g.origin === "https://example.test").mode,
    "basic",
  );
  console.log("PASS HTTPS automatic connection and same-site revisit");
} finally {
  stop = true;
  await pump;
  await ctx?.close();
  await rt.close();
}
