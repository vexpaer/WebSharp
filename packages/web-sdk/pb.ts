export class PositronError extends Error {
  constructor(
    public code: string,
    message = code,
    public requestId?: string,
  ) {
    super(message);
  }
}
export interface Ticket {
  url: string;
  ticket: string;
  sessionId: string;
}
function packet(
  kind: number,
  pos: bigint,
  data = new Uint8Array(0) as Uint8Array,
) {
  const buf = new Uint8Array(24 + data.length),
    v = new DataView(buf.buffer);
  v.setUint32(0, 0x314250, true);
  buf[4] = kind;
  v.setBigUint64(8, pos, true);
  v.setUint32(16, data.length, true);
  buf.set(data, 24);
  return buf;
}
async function open(t: Ticket, signal?: AbortSignal) {
  if (signal?.aborted) throw new PositronError("CANCELLED");
  if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(t.url))
    throw new PositronError("DATA_CHANNEL_BLOCKED");
  const socket = new WebSocket(t.url);
  socket.binaryType = "arraybuffer";
  let pos = 0n,
    failure: Error | undefined,
    ready = false;
  const queue: Uint8Array[] = [];
  let wake: (() => void) | undefined;
  const fail = (code: string) => {
    failure ??= new PositronError(code);
    wake?.();
    socket.close();
  };
  const abort = () => fail("CANCELLED");
  signal?.addEventListener("abort", abort, { once: true });
  socket.onopen = () =>
    socket.send(JSON.stringify({ ticket: t.ticket, sessionId: t.sessionId }));
  socket.onmessage = (e) => {
    queue.push(new Uint8Array(e.data));
    wake?.();
  };
  socket.onerror = () => fail(ready ? "STREAM_CLOSED" : "DATA_CHANNEL_BLOCKED");
  socket.onclose = () => {
    signal?.removeEventListener("abort", abort);
    fail(ready ? "STREAM_CLOSED" : "DATA_CHANNEL_BLOCKED");
  };
  async function next() {
    if (!queue.length && !failure)
      await new Promise<void>((r) => {
        wake = r;
      });
    const b = queue.shift();
    if (!b) throw failure;
    const v = new DataView(b.buffer);
    if (
      b.length < 24 ||
      v.getUint32(0, true) !== 0x314250 ||
      b[5] ||
      v.getUint16(6, true) ||
      v.getUint32(20, true) ||
      (b[4] !== 5 && v.getBigUint64(8, true) !== pos) ||
      v.getUint32(16, true) !== b.length - 24 ||
      b.length > 1048600
    ) {
      socket.close();
      throw new PositronError("INVALID_ARGUMENT");
    }
    if (b[4] === 5)
      throw new PositronError(
        JSON.parse(new TextDecoder().decode(b.subarray(24))).code,
      );
    return b;
  }
  async function expect(kind: number) {
    const b = await next();
    if (b[4] !== kind) throw new PositronError("STREAM_CLOSED");
  }
  await expect(2);
  ready = true;
  return {
    next,
    expect,
    send: (kind: number, data?: Uint8Array) =>
      socket.send(packet(kind, pos, data)),
    advance: (n: number) => (pos += BigInt(n)),
    abort,
  };
}
export async function readable(t: Ticket, signal?: AbortSignal) {
  return download(await open(t, signal));
}

// The ticket fixes the method and URL. Credentials and body never enter
// postMessage, the consent panel, the permission store or process arguments.
export async function networkResponse(
  t: Ticket,
  payload: Uint8Array,
  signal?: AbortSignal,
) {
  const c = await open(t, signal);
  try {
    c.send(1, payload);
    const head = await c.next();
    if (head[4] !== 1) throw new PositronError("INVALID_ARGUMENT");
    const { status, contentType } = JSON.parse(
      new TextDecoder().decode(head.subarray(24)),
    );
    c.advance(head.length - 24);
    const body = download(c, true);
    if (status === 204 || status === 205) {
      await body.cancel();
      return new Response(null, { status });
    }
    return new Response(body, {
      status,
      headers: { "Content-Type": contentType },
    });
  } catch (error) {
    c.abort();
    throw error;
  }
}
function download(c: Awaited<ReturnType<typeof open>>, ack = false) {
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (ack) c.send(2);
      const b = await c.next();
      if (b[4] === 3) {
        ctrl.close();
        return;
      }
      if (b[4] !== 1) throw new PositronError("INVALID_ARGUMENT");
      ctrl.enqueue(b.subarray(24));
      c.advance(b.length - 24);
      ack = true;
    },
    cancel: c.abort,
  });
}
export async function writable(t: Ticket, signal?: AbortSignal) {
  const c = await open(t, signal);
  return new WritableStream<Uint8Array>({
    async write(b) {
      for (let i = 0; i < b.length; i += 1048576) {
        const part = b.subarray(i, i + 1048576);
        c.send(1, part);
        c.advance(part.length);
        await c.expect(2);
      }
    },
    async close() {
      c.send(3);
      try {
        await c.expect(3);
      } catch (e) {
        if (
          e instanceof PositronError &&
          ["IO_ERROR", "REVOKED"].includes(e.code)
        )
          throw e;
        throw new PositronError("COMMIT_UNKNOWN");
      }
    },
    abort: c.abort,
  });
}
