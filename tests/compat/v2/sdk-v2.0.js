const U = { v: { const: 2 } }, I = {
  properties: U
};
class p extends Error {
  constructor(s, n = s, r) {
    super(n), this.code = s, this.requestId = r;
  }
}
function _(w, s, n = new Uint8Array(0)) {
  const r = new Uint8Array(24 + n.length), c = new DataView(r.buffer);
  return c.setUint32(0, 3228240, !0), r[4] = w, c.setBigUint64(8, s, !0), c.setUint32(16, n.length, !0), r.set(n, 24), r;
}
async function g(w, s) {
  if (s != null && s.aborted) throw new p("CANCELLED");
  if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(w.url))
    throw new p("DATA_CHANNEL_BLOCKED");
  const n = new WebSocket(w.url);
  n.binaryType = "arraybuffer";
  let r = 0n, c, l = !1;
  const t = [];
  let e;
  const o = (a) => {
    c ?? (c = new p(a)), e == null || e(), n.close();
  }, i = () => o("CANCELLED");
  s == null || s.addEventListener("abort", i, { once: !0 }), n.onopen = () => n.send(JSON.stringify({ ticket: w.ticket, sessionId: w.sessionId })), n.onmessage = (a) => {
    t.push(new Uint8Array(a.data)), e == null || e();
  }, n.onerror = () => o(l ? "STREAM_CLOSED" : "DATA_CHANNEL_BLOCKED"), n.onclose = () => {
    s == null || s.removeEventListener("abort", i), o(l ? "STREAM_CLOSED" : "DATA_CHANNEL_BLOCKED");
  };
  async function d() {
    !t.length && !c && await new Promise((b) => {
      e = b;
    });
    const a = t.shift();
    if (!a) throw c;
    const u = new DataView(a.buffer);
    if (a.length < 24 || u.getUint32(0, !0) !== 3228240 || a[5] || u.getUint16(6, !0) || u.getUint32(20, !0) || a[4] !== 5 && u.getBigUint64(8, !0) !== r || u.getUint32(16, !0) !== a.length - 24 || a.length > 1048600)
      throw n.close(), new p("INVALID_ARGUMENT");
    if (a[4] === 5)
      throw new p(
        JSON.parse(new TextDecoder().decode(a.subarray(24))).code
      );
    return a;
  }
  async function f(a) {
    if ((await d())[4] !== a) throw new p("STREAM_CLOSED");
  }
  return await f(2), l = !0, {
    next: d,
    expect: f,
    send: (a, u) => n.send(_(a, r, u)),
    advance: (a) => r += BigInt(a),
    abort: i
  };
}
async function N(w, s) {
  return S(await g(w, s));
}
async function R(w, s, n) {
  const r = await g(w, n);
  try {
    r.send(1, s);
    const c = await r.next();
    if (c[4] !== 1) throw new p("INVALID_ARGUMENT");
    const { status: l, contentType: t } = JSON.parse(
      new TextDecoder().decode(c.subarray(24))
    );
    r.advance(c.length - 24);
    const e = S(r, !0);
    return l === 204 || l === 205 ? (await e.cancel(), new Response(null, { status: l })) : new Response(e, {
      status: l,
      headers: { "Content-Type": t }
    });
  } catch (c) {
    throw r.abort(), c;
  }
}
function S(w, s = !1) {
  return new ReadableStream({
    async pull(n) {
      s && w.send(2);
      const r = await w.next();
      if (r[4] === 3) {
        n.close();
        return;
      }
      if (r[4] !== 1) throw new p("INVALID_ARGUMENT");
      n.enqueue(r.subarray(24)), w.advance(r.length - 24), s = !0;
    },
    cancel: w.abort
  });
}
async function T(w, s) {
  const n = await g(w, s);
  return new WritableStream({
    async write(r) {
      for (let c = 0; c < r.length; c += 1048576) {
        const l = r.subarray(c, c + 1048576);
        n.send(1, l), n.advance(l.length), await n.expect(2);
      }
    },
    async close() {
      n.send(3);
      try {
        await n.expect(3);
      } catch (r) {
        throw r instanceof p && ["IO_ERROR", "REVOKED"].includes(r.code) ? r : new p("COMMIT_UNKNOWN");
      }
    },
    abort: n.abort
  });
}
const M = (w) => new Promise((s) => setTimeout(s, w));
async function x(w = {}) {
  if (typeof window > "u" || self !== top || !["https:", "file:"].includes(location.protocol))
    throw new p("NOT_CONNECTED");
  let s = "";
  function n(t, e = {}, o = {}) {
    return new Promise((i, d) => {
      var C, D;
      const f = crypto.randomUUID(), a = location.origin, u = location.protocol === "file:", b = (y, h) => {
        var E;
        clearTimeout(m), removeEventListener("message", O), (E = o.signal) == null || E.removeEventListener("abort", v), y ? d(
          new p(
            y,
            y === "NOT_CONNECTED" ? "Positron is unavailable. Check the extension and site access." : y,
            f
          )
        ) : i(h);
      }, L = () => window.postMessage(
        { bridge: "positron.cancel", id: f },
        u ? "/" : a
      ), v = () => {
        L(), b("CANCELLED");
      }, A = () => {
        L(), b(
          t === "session.open" ? "NOT_CONNECTED" : /spawn|shell|launch|terminal.open|fs.(move|remove|mkdir)/.test(t) ? "COMMIT_UNKNOWN" : "TIMEOUT"
        );
      };
      let m = setTimeout(
        A,
        o.timeoutMs ?? (t === "session.open" ? 5e3 : t === "fs.select" ? 12e4 : 1e4)
      );
      function O(y) {
        var E;
        const h = y.data;
        y.source === window && (u ? ["null", "file://"].includes(y.origin) : y.origin === a) && (h == null ? void 0 : h.id) === f && (h.bridge === "positron.pending" && o.timeoutMs === void 0 && (clearTimeout(m), m = setTimeout(A, t === "fs.select" ? 24e4 : 125e3)), h.bridge === "positron.response" && b(h.ok ? void 0 : ((E = h.error) == null ? void 0 : E.code) ?? "INTERNAL", h.result));
      }
      if ((C = o.signal) != null && C.aborted) return v();
      (D = o.signal) == null || D.addEventListener("abort", v, { once: !0 }), addEventListener("message", O), window.postMessage(
        {
          bridge: "positron.request",
          v: I.properties.v.const,
          type: "request",
          id: f,
          op: t,
          params: e,
          sessionId: s,
          operationKey: o.operationKey
        },
        u ? "/" : a
      );
    });
  }
  s = await n("session.open", {}, w);
  async function* r(t, e) {
    const o = (await N(t, e)).getReader();
    try {
      for (; ; ) {
        const { done: i, value: d } = await o.read();
        if (i) return;
        yield d;
      }
    } finally {
      await o.cancel().catch(() => {
      });
    }
  }
  function c(t) {
    return {
      id: t,
      info: () => n("job.get", { id: t }),
      async wait({ signal: e, timeoutMs: o } = {}) {
        const i = o === void 0 ? void 0 : AbortSignal.timeout(o), d = i && e ? AbortSignal.any([e, i]) : i ?? e;
        try {
          const f = await n(
            "job.wait",
            { id: t },
            { signal: d }
          );
          for await (const a of r(f, d))
            return JSON.parse(new TextDecoder().decode(a));
          throw new p("STREAM_CLOSED");
        } catch (f) {
          throw i != null && i.aborted && !(e != null && e.aborted) ? new p("TIMEOUT") : f;
        }
      },
      async *output({ signal: e, channel: o, from: i, follow: d } = {}) {
        const f = await n(
          "job.output.open",
          { id: t, channel: o, from: i, follow: d },
          { signal: e }
        ), a = ["stdout", "stderr", "pty"];
        for await (const u of r(f, e)) {
          if (u.byteLength <= 9 || u[0] >= a.length)
            throw new p("INVALID_ARGUMENT");
          const b = new DataView(
            u.buffer,
            u.byteOffset
          ).getBigUint64(1, !0);
          yield {
            channel: a[u[0]],
            offset: String(b),
            bytes: u.subarray(9)
          };
        }
      },
      async openStdin(e) {
        return T(
          await n("job.input.open", { id: t }, { signal: e }),
          e
        );
      },
      async write(e) {
        const o = (await this.openStdin()).getWriter();
        await o.write(
          typeof e == "string" ? new TextEncoder().encode(e) : e
        ), await o.close();
      },
      closeStdin: () => n("job.closeStdin", { id: t }),
      stop: (e) => n("job.stop", { id: t, ...e }),
      resize: (e, o) => n("terminal.resize", { id: t, cols: e, rows: o })
    };
  }
  function l(t) {
    return {
      id: t,
      info: () => n("service.get", { id: t }),
      stop: (e) => n("service.stop", { id: t, ...e }),
      async openChannel(e) {
        const o = await n(
          "service.channel.open",
          { id: t },
          e
        ), i = await N(o.read, e == null ? void 0 : e.signal);
        try {
          return {
            readable: i,
            writable: await T(o.write, e == null ? void 0 : e.signal)
          };
        } catch (d) {
          throw await i.cancel().catch(() => {
          }), d;
        }
      }
    };
  }
  return {
    info: () => n("session.info"),
    disconnect: () => n("session.close"),
    network: {
      async fetch(t, e = {}) {
        const { method: o = "GET", body: i = "", bearer: d = "", signal: f } = e;
        if (typeof i != "string" || typeof d != "string" || o === "GET" && i || /[^\x21-\x7e]/.test(d) || d.length > 8192)
          throw new p("INVALID_ARGUMENT");
        const a = new TextEncoder().encode(
          JSON.stringify({ bearer: d, body: i })
        );
        if (a.byteLength > 1048576)
          throw new p("RESOURCE_EXHAUSTED");
        const u = await n(
          "network.open",
          { url: new URL(t).href, method: o },
          { signal: f }
        );
        return R(u, a, f);
      }
    },
    process: {
      spawn: async (t, e) => c((await n("process.spawn", t, e)).id),
      shell: async (t, e) => c((await n("process.shell", t, e)).id)
    },
    terminal: {
      open: async (t, e) => c((await n("terminal.open", t, e)).id)
    },
    jobs: {
      get: async (t) => c((await n("job.get", { id: t })).id),
      list: (t) => n("job.list", t),
      forget: (t) => n("job.forget", { id: t })
    },
    services: {
      launch: async (t, e) => l((await n("service.launch", t, e)).id),
      get: async (t) => l((await n("service.get", { id: t })).id),
      list: () => n("service.list")
    },
    fs: {
      select: (t) => n("fs.select", t),
      stat: (t) => n("fs.stat", { ref: t }),
      list: (t, e) => n("fs.list", { ref: t, ...e }),
      mkdir: (t, e) => n("fs.mkdir", { ref: t, ...e }),
      remove: (t, e) => n("fs.remove", { ref: t, ...e }),
      move: (t, e, o) => n("fs.move", { from: t, to: e, ...o }),
      async read(t, { signal: e, ...o } = {}) {
        return N(
          await n("fs.read.open", { ref: t, ...o }, { signal: e }),
          e
        );
      },
      async write(t, { signal: e, ...o }) {
        return T(
          await n("fs.write.open", { ref: t, ...o }, { signal: e }),
          e
        );
      },
      async *watch(t, { recursive: e, signal: o } = {}) {
        const i = await n(
          "fs.watch.subscribe",
          { ref: t, recursive: e },
          { signal: o }
        ), d = new TextDecoder();
        for await (const f of r(i, o))
          yield JSON.parse(d.decode(f));
      }
    },
    environment: {
      resolve: (t) => n("environment.resolve", { tool: t }),
      inspect: () => n("environment.inspect")
    },
    system: {
      snapshot: () => n("system.snapshot"),
      async *watch(t) {
        for (; !(t != null && t.aborted); )
          yield await n("system.snapshot"), await M(1e3);
      }
    }
  };
}
function k(w) {
  let s = 0, n = !1, r = !0;
  const c = async () => {
    if (document.hidden || !r || n) return;
    const o = s;
    n = !0;
    try {
      const i = await x(), { mode: d } = await i.info();
      o === s && (r = !1, w(i, d));
    } catch (i) {
      o === s && (r = [
        "INACTIVE_TAB",
        "BUSY",
        "HOST_MISSING",
        "NOT_CONNECTED"
      ].includes(i.code ?? ""));
    } finally {
      o === s && (n = !1);
    }
  }, l = (o) => {
    s++, n = !1, r = o, w(void 0, ""), o && c();
  }, t = (o) => {
    var i;
    o.source === window && ((i = o.data) == null ? void 0 : i.bridge) === "positron.state" && l(o.data.refresh === !0);
  }, e = (o) => {
    o.persisted && l(!0);
  };
  return window.addEventListener("message", t), window.addEventListener("pageshow", e), document.addEventListener("visibilitychange", c), c(), () => {
    s++, document.removeEventListener("visibilitychange", c), window.removeEventListener("message", t), window.removeEventListener("pageshow", e);
  };
}
export {
  p as PositronError,
  k as autoConnect,
  x as connect
};
