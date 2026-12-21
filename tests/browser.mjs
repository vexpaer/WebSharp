import { enableTestLoopback } from "../tools/test-network.mjs";
import { chromium } from "playwright";
import { runtime, uuid } from "./runtime.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const rt = await runtime();
let browser;
const origins = ["https://positron-a.test", "https://positron-b.test:8443"];
try {
  const admin = await rt.host();
  async function launch() {
    browser = await chromium.launch({ channel: "chromium", headless: true });
    console.log("Chromium", browser.version());
  }
  await launch();
  async function site(origin, approve = true) {
    const h = await rt.host(),
      ctx = { origin, doc: uuid() };
    const p = await browser.newPage();
    await enableTestLoopback(p, [origin]);
    await p.route(origin + "/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Positron SDK fixture</title>",
      }),
    );
    await p.goto(origin);
    p.on("close", () => h.close());
    p.on("console", (m) => {
      if (m.type() === "error") console.log(m.text());
    });
    // Test-only control transport for these local fixtures. The file channel uses real WebSockets.
    await p.exposeFunction("testTransport", async (m) => {
      if (
        !/^(session|process|job|terminal|fs|service|system|environment|network)\./.test(
          m.op,
        )
      )
        throw Error("invalid method");
      return h.call(m.op, m.params, {
        ...ctx,
        id: m.id,
        sessionId: m.sessionId,
      });
    });
    await p.evaluate(() =>
      addEventListener("message", async (e) => {
        if (e.data?.bridge === "positron.request")
          postMessage(
            {
              ...(await window.testTransport(e.data)),
              bridge: "positron.response",
            },
            location.origin,
          );
      }),
    );
    await p.addScriptTag({ path: "packages/web-sdk/dist/index.iife.js" });
    if (approve) {
      assert.equal(
        await p.evaluate(async () => {
          const session = await Positron.connect();
          const { mode } = await session.info();
          await session.disconnect();
          return mode;
        }),
        "basic",
      );
      assert.ok(
        (
          await admin.call(
            "grant.approve",
            { mode: "full", remember: true },
            ctx,
          )
        ).ok,
      );
    }
    await p.evaluate(async () => {
      window.addEventListener("message", (e) => {
        if (e.data?.bridge === "positron.request" && e.data.sessionId)
          window.lastSession = e.data.sessionId;
      });
      window.rt = await Positron.connect();
      await window.rt.info();
    });
    return p;
  }
  const p = await site(origins[0]);
  const file = join(rt.root, "sample.csv");
  const size = Number(process.env.PB_BYTES || 3145761);
  await p.evaluate(
    async ({ file, size }) => {
      const ref = { path: file },
        w = (await rt.fs.write(ref, { mode: "create" })).getWriter();
      const chunk = new Uint8Array(1048576);
      for (let i = 0; i < chunk.length; i++) chunk[i] = i % 251;
      for (let n = 0; n < size; n += chunk.length)
        await w.write(chunk.subarray(0, Math.min(chunk.length, size - n)));
      await w.close();
      const r = (await rt.fs.read(ref)).getReader();
      let pos = 0;
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        for (let i = 0; i < value.length; i++)
          if (value[i] !== chunk[pos++ % chunk.length])
            throw Error("byte mismatch");
      }
      if (pos !== size) throw Error("wrong length");
    },
    { file, size },
  );
  console.log("PASS PB1 round trip", size);
  writeFileSync(file, "1,2\n3,4\n");
  const p2 = await site(origins[1]);
  const ticket = await p.evaluate(async (file) => {
    const sessionId = window.lastSession;
    return (
      await window.testTransport({
        id: crypto.randomUUID(),
        op: "fs.read.open",
        sessionId,
        params: { ref: { path: file } },
      })
    ).result;
  }, file);
  assert.ok(ticket?.ticket);
  const probe = async (page, t) =>
    page.evaluate(
      (t) =>
        new Promise((resolve) => {
          const ws = new WebSocket(t.url);
          ws.onopen = () => ws.send(JSON.stringify(t));
          ws.onmessage = () => {
            resolve(true);
            ws.close();
          };
          ws.onclose = () => resolve(false);
        }),
      t,
    );
  assert.equal(await probe(p2, ticket), false);
  const valid = await p.evaluate(
    async (file) =>
      (
        await window.testTransport({
          id: crypto.randomUUID(),
          op: "fs.read.open",
          sessionId: window.lastSession,
          params: { ref: { path: file } },
        })
      ).result,
    file,
  );
  assert.equal(await probe(p, valid), true);
  assert.equal(await probe(p, valid), false);
  console.log("PASS wrong WebSocket origin and ticket replay denied");
  const result = await p.evaluate(async () => {
    const term = await rt.terminal.open({ shell: "cmd", cols: 80, rows: 25 });
    await term.resize(100, 30);
    await term.write("\x1b[1;1R");
    await term.write("echo POSITRON_PTY_OK\r");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let output = "";
    try {
      for await (const part of term.output({
        channel: "pty",
        follow: true,
        signal: ctrl.signal,
      })) {
        output += new TextDecoder().decode(part.bytes);
        if (output.includes("POSITRON_PTY_OK")) break;
      }
    } finally {
      clearTimeout(timer);
      await term.stop({ force: true });
    }
    return output;
  });
  assert.match(result, /POSITRON_PTY_OK/);
  console.log("PASS ConPTY write, resize and output");
  for (const page of [p, p2]) {
    const sum = await page.evaluate(
      async ({ exe, file }) => {
        const service = await rt.services.launch({
          process: { executable: exe },
          protocol: "stdio-framed-v1",
        });
        const ch = await service.openChannel(),
          r = ch.readable.getReader(),
          w = ch.writable.getWriter();
        const read = async () =>
          JSON.parse(new TextDecoder().decode((await r.read()).value));
        if (!(await read()).ready) throw Error("no ready");
        await w.write(new TextEncoder().encode(JSON.stringify({ path: file })));
        const reply = await read();
        await w.close();
        await r.cancel();
        await service.stop({ force: true });
        return reply.sum;
      },
      { exe: rt.bin("positron-backend"), file },
    );
    assert.equal(sum, 10);
  }
  console.log("PASS two origins native backend");
  const job = await p.evaluate(
    async () =>
      (
        await rt.process.shell({
          shell: "powershell",
          lifetime: "persistent",
          command: "Start-Sleep -Seconds 4; Write-Output persisted",
        })
      ).id,
  );
  assert.equal(
    await p2.evaluate((id) => rt.jobs.get(id).catch((e) => e.code), job),
    "NOT_FOUND",
  );
  await browser.close();
  await new Promise((resolve) => setTimeout(resolve, 5000));
  await launch();
  const restored = await site(origins[0], false);
  assert.match(
    await restored.evaluate(async (id) => {
      const j = await rt.jobs.get(id);
      let out = "";
      for await (const e of j.output({ follow: true }))
        out += new TextDecoder().decode(e.bytes);
      return out;
    }, job),
    /persisted/,
  );
  console.log("PASS browser exit, persisted grant, job output after restart");
} finally {
  await browser?.close();
  await rt.close();
}
