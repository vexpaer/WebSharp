import { enableTestLoopback } from "../tools/test-network.mjs";
import { chromium } from "playwright";
import { runtime, uuid } from "./runtime.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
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
      assert.ok((await admin.call("grant.approve", { mode: "full" }, ctx)).ok);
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
  const directory = join(rt.root, "watch");
  mkdirSync(directory);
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
  const logs = await p.evaluate(async (executable) => {
    const job = await rt.process.spawn({
      executable,
      args: [
        "-e",
        "process.stdout.write(Buffer.alloc(32 * 1024 * 1024 + 5,65));process.stderr.write('error')",
      ],
    });
    const info = await job.wait({ timeoutMs: 20000 });
    const read = async (opts) => {
      const rows = [];
      for await (const { channel, offset, bytes } of job.output(opts)) {
        const last = rows.at(-1);
        if (last?.channel === channel && last.end === Number(offset))
          last.end += bytes.length;
        else
          rows.push({
            channel,
            start: Number(offset),
            end: Number(offset) + bytes.length,
          });
      }
      return rows;
    };
    const both = await read({});
    const tail = await read({
      from: String(32 * 1024 * 1024 - 4),
      channel: "stdout",
    });
    await rt.jobs.forget(job.id);
    return { truncated: info.outputTruncated, both, tail };
  }, process.execPath);
  const seg = 16 * 1024 * 1024;
  assert.equal(logs.truncated, true);
  assert.equal(logs.both.find((e) => e.channel === "stdout").start, seg);
  assert.deepEqual(
    logs.both.find((e) => e.channel === "stderr"),
    { channel: "stderr", start: 0, end: 5 },
  );
  assert.deepEqual(logs.tail, [
    { channel: "stdout", start: seg * 2 - 4, end: seg * 2 + 5 },
  ]);
  console.log(
    "PASS multiplexed output, log rotation and byte offset across segments",
  );
  const idle = await p.evaluate(async (path) => {
    const term = await rt.terminal.open({ shell: "cmd", cols: 80, rows: 25 });
    const controller = new AbortController();
    const { signal } = controller;
    const delay = (ms) => new Promise((r) => setTimeout(r, ms));
    const events = rt.fs.watch({ path }, { signal })[Symbol.asyncIterator]();
    const changed = events.next();
    let output = "";
    const stream = (async () => {
      for await (const e of term.output({ follow: true, signal }))
        output += new TextDecoder().decode(e.bytes);
    })();
    const done = term.wait({ timeoutMs: 18000 });
    const timeout = await term.wait({ timeoutMs: 150 }).catch((e) => e.code);
    const cancel = new AbortController();
    const cancelled = term.wait({ signal: cancel.signal }).catch((e) => e.code);
    cancel.abort();
    await term.write("\x1b[1;1R");
    await delay(1500);
    const calls = [];
    const listen = (e) => {
      if (e.data?.bridge === "positron.request") calls.push(e.data.op);
    };
    addEventListener("message", listen);
    await delay(5000);
    removeEventListener("message", listen);
    await term.write("echo WAKE_UP & exit\r");
    const ref = { path: path + "\\new.txt" };
    const writer = (await rt.fs.write(ref, { mode: "create" })).getWriter();
    await writer.close();
    const event = await Promise.race([changed, delay(4000).then(() => null)]);
    await stream;
    controller.abort();
    if (event) await events.return();
    return {
      calls,
      timeout,
      cancelled: await cancelled,
      changed: !!event?.value?.paths?.length,
      exit: (await done).state,
      output,
    };
  }, directory);
  assert.deepEqual(idle.calls, []);
  assert.equal(idle.timeout, "TIMEOUT");
  assert.equal(idle.cancelled, "CANCELLED");
  assert.equal(idle.changed, true);
  assert.equal(idle.exit, "exited");
  assert.match(idle.output, /WAKE_UP/);
  console.log(
    "PASS idle PTY + wait + directory",
    idle.calls.length,
    "requests / 5s, wake and cancel",
  );

  const unconsumed = await p.evaluate(async (executable) => {
    const service = await rt.services.launch({
      protocol: "stdio-framed-v1",
      process: {
        executable,
        args: [
          "-e",
          "for(let i=0;i<20;i++)process.stdout.write(Buffer.from([1,0,0,0,65]))",
        ],
      },
    });
    const task = await rt.jobs.get(service.id);
    return (await task.wait({ timeoutMs: 6000 })).state;
  }, process.execPath);
  assert.equal(unconsumed, "exited");
  console.log("PASS service exit with a full queue and no consumer");

  for (const page of [p, p2]) {
    const sum = await page.evaluate(
      async ({ exe, idleMs }) => {
        // Each origin has a separate sandbox. The backend runs in its app
        // directory and cannot access arbitrary files in the host temp dir.
        const file = "sample.csv";
        const writer = (
          await rt.fs.write({ root: "app", path: file }, { mode: "create" })
        ).getWriter();
        await writer.write(new TextEncoder().encode("1,2\n3,4\n"));
        await writer.close();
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
        if ((await service.openChannel().catch((e) => e.code)) !== "BUSY")
          throw Error("duplicate reader");
        await w.write(new TextEncoder().encode(JSON.stringify({ path: file })));
        const reply = await read();
        if (reply.error) throw Error("Backend read failed: " + reply.error);
        if (idleMs) {
          await new Promise((resolve) => setTimeout(resolve, idleMs));
          await w.write(
            new TextEncoder().encode(JSON.stringify({ path: file })),
          );
          if ((await read()).sum !== reply.sum)
            throw Error("idle channel failed");
        }
        await w.close();
        await r.cancel();
        await service.stop({ force: true });
        return reply.sum;
      },
      {
        exe: rt.bin("positron-backend"),
        idleMs: page === p ? Number(process.env.PB_IDLE_MS ?? 61000) : 0,
      },
    );
    assert.equal(sum, 10);
  }
  console.log(
    "PASS two origins native backend, same channel after idle",
    process.env.PB_IDLE_MS ?? 61000,
    "ms",
  );
  const job = await p.evaluate(
    async () =>
      (
        await rt.process.shell({
          shell: "powershell",
          lifetime: "persistent",
          command:
            "[Threading.Thread]::Sleep(4000); [Console]::WriteLine('persisted')",
        })
      ).id,
  );
  assert.equal(
    await p2.evaluate((id) => rt.jobs.get(id).catch((e) => e.code), job),
    "NOT_FOUND",
  );
  await p2.evaluate((path) => {
    window.waiting = rt.fs
      .watch({ path })
      [Symbol.asyncIterator]()
      .next()
      .catch((e) => e.code);
  }, directory);
  await p2.waitForTimeout(500);
  assert.ok((await admin.call("grant.revoke", {}, { origin: origins[1] })).ok);
  assert.equal(
    await p2.evaluate(() =>
      Promise.race([window.waiting, new Promise((r) => setTimeout(r, 4000))]),
    ),
    "REVOKED",
  );
  console.log("PASS revoke while watch is idle");
  await browser.close();
  for (let i = 0; i < 120; i++) {
    const status = (await admin.call("admin.status")).result;
    if (status.jobs.find((j) => j.id === job)?.state === "exited") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await rt.restart();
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
