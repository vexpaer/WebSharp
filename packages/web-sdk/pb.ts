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
  protocol?: string;
}

const MAX_CHUNK = 1048576;
const PB1_MAGIC = 0x314250;
const PB2_MAGIC = 0x324250;
export const PB2_FLAG_FIN = 0x01;
export const PB2_KIND = {
  OPEN: 1,
  OPEN_OK: 2,
  DATA: 3,
  CREDIT: 4,
  END: 5,
  ERROR: 6,
  CANCEL: 7,
  PING: 8,
  PONG: 9,
} as const;

export interface Pb2Frame {
  kind: number;
  flags: number;
  streamId: number;
  credit: bigint;
  payload: Uint8Array;
}

export function encodePb2Frame(
  kind: number,
  streamId: number,
  payload: Uint8Array = new Uint8Array(0),
  flags = 0,
  credit = 0n,
): Uint8Array {
  if (payload.byteLength > MAX_CHUNK)
    throw new PositronError("INVALID_ARGUMENT");
  const buf = new Uint8Array(24 + payload.byteLength);
  const v = new DataView(buf.buffer);
  v.setUint32(0, PB2_MAGIC, true);
  buf[4] = kind;
  buf[5] = flags;
  v.setUint16(6, 0, true);
  v.setUint32(8, streamId, true);
  v.setUint32(12, payload.byteLength, true);
  v.setBigUint64(16, credit, true);
  buf.set(payload, 24);
  return buf;
}

export function decodePb2Frame(buf: Uint8Array): Pb2Frame {
  if (buf.byteLength < 24 || buf.byteLength > 24 + MAX_CHUNK)
    throw new PositronError("INVALID_ARGUMENT");
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const len = v.getUint32(12, true);
  if (
    v.getUint32(0, true) !== PB2_MAGIC ||
    (buf[5] & ~PB2_FLAG_FIN) !== 0 ||
    v.getUint16(6, true) !== 0 ||
    len !== buf.byteLength - 24
  )
    throw new PositronError("INVALID_ARGUMENT");
  return {
    kind: buf[4],
    flags: buf[5],
    streamId: v.getUint32(8, true),
    credit: v.getBigUint64(16, true),
    payload: buf.subarray(24),
  };
}

interface MuxStreamState {
  queue: Pb2Frame[];
  wake?: () => void;
  failure?: Error;
  opened: boolean;
  openResolve?: (credit: bigint) => void;
  openReject?: (err: Error) => void;
  peerCredit: bigint;
  creditWaiters: (() => void)[];
}

export interface MuxStream {
  streamId: number;
  next(): Promise<Pb2Frame>;
  sendData(chunk: Uint8Array, fin?: boolean): Promise<void>;
  sendEnd(): void;
  grantCredit(bytes: number): void;
  cancel(): void;
}

/**
 * Single persistent full-duplex PB2 multiplexed WebSocket per session.
 * Transparently falls back to legacy PB1 when talking to older runtimes.
 */
export class MuxClient {
  private socket?: WebSocket;
  private connecting?: Promise<void>;
  private nextId = 1;
  private streams = new Map<number, MuxStreamState>();
  private pingTimer?: ReturnType<typeof setInterval>;
  private pingSeq = 1n;
  private closed = false;
  private unsupported = false;

  constructor(private readonly fetchTicket: () => Promise<Ticket>) {}

  get canMultiplex() {
    return !this.unsupported && !this.closed;
  }

  private teardown(code: string) {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    const err = new PositronError(code);
    for (const s of this.streams.values()) {
      s.failure ??= err;
      s.openReject?.(err);
      s.wake?.();
      for (const w of s.creditWaiters.splice(0)) w();
    }
    this.streams.clear();
    const sock = this.socket;
    this.socket = undefined;
    this.connecting = undefined;
    try {
      sock?.close();
    } catch {
      /* Ignore close errors on already-closed sockets. */
    }
  }

  close() {
    this.closed = true;
    this.teardown("STREAM_CLOSED");
  }

  private async ensureConnected(): Promise<void> {
    if (this.closed) throw new PositronError("SESSION_EXPIRED");
    if (this.socket?.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      let ticket: Ticket;
      try {
        ticket = await this.fetchTicket();
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "NOT_SUPPORTED" || code === "DENIED")
          this.unsupported = true;
        throw e;
      }
      if (!/^ws:\/\/127\.0\.0\.1:\d+\/mux$/.test(ticket.url)) {
        this.unsupported = true;
        throw new PositronError("DATA_CHANNEL_BLOCKED");
      }
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(ticket.url);
        ws.binaryType = "arraybuffer";
        let ready = false;
        const fail = (code: string) => {
          const err = new PositronError(code);
          if (!ready) reject(err);
          this.teardown(code);
        };
        ws.onopen = () =>
          ws.send(
            JSON.stringify({
              ticket: ticket.ticket,
              sessionId: ticket.sessionId,
            }),
          );
        ws.onerror = () =>
          fail(ready ? "STREAM_CLOSED" : "DATA_CHANNEL_BLOCKED");
        ws.onclose = () =>
          fail(ready ? "STREAM_CLOSED" : "DATA_CHANNEL_BLOCKED");
        ws.onmessage = (e) => {
          try {
            const frame = decodePb2Frame(new Uint8Array(e.data));
            if (!ready) {
              if (frame.kind === PB2_KIND.OPEN_OK && frame.streamId === 0) {
                ready = true;
                this.socket = ws;
                this.pingTimer = setInterval(() => {
                  if (this.socket?.readyState === WebSocket.OPEN) {
                    this.socket.send(
                      encodePb2Frame(
                        PB2_KIND.PING,
                        0,
                        undefined,
                        0,
                        this.pingSeq++,
                      ),
                    );
                  }
                }, 20000);
                resolve();
              } else {
                fail("INVALID_ARGUMENT");
              }
              return;
            }
            this.dispatch(frame);
          } catch {
            fail("INVALID_ARGUMENT");
          }
        };
      });
    })().finally(() => {
      this.connecting = undefined;
    });

    return this.connecting;
  }

  private dispatch(frame: Pb2Frame) {
    if (frame.kind === PB2_KIND.PONG) return;
    if (frame.kind === PB2_KIND.PING) {
      this.socket?.send(
        encodePb2Frame(PB2_KIND.PONG, 0, undefined, 0, frame.credit),
      );
      return;
    }
    const state = this.streams.get(frame.streamId);
    if (!state) return;

    if (frame.kind === PB2_KIND.OPEN_OK) {
      state.opened = true;
      state.peerCredit = frame.credit;
      state.openResolve?.(frame.credit);
      state.openResolve = undefined;
      state.openReject = undefined;
      return;
    }
    if (frame.kind === PB2_KIND.CREDIT) {
      state.peerCredit += frame.credit;
      for (const wake of state.creditWaiters.splice(0)) wake();
      return;
    }
    if (frame.kind === PB2_KIND.ERROR) {
      let code = "IO_ERROR";
      try {
        code = JSON.parse(new TextDecoder().decode(frame.payload)).code ?? code;
      } catch {
        /* Fallback to IO_ERROR */
      }
      const err = new PositronError(code);
      state.failure ??= err;
      this.streams.delete(frame.streamId);
      if (!state.opened) {
        state.openReject?.(err);
      } else {
        state.wake?.();
        for (const w of state.creditWaiters.splice(0)) w();
      }
      return;
    }
    state.queue.push(frame);
    if (
      frame.kind === PB2_KIND.END ||
      (frame.kind === PB2_KIND.DATA && (frame.flags & PB2_FLAG_FIN) !== 0)
    ) {
      this.streams.delete(frame.streamId);
    }
    state.wake?.();
  }

  async openStream(ticket: Ticket, signal?: AbortSignal): Promise<MuxStream> {
    if (signal?.aborted) throw new PositronError("CANCELLED");
    await this.ensureConnected();
    const ws = this.socket;
    if (!ws || ws.readyState !== WebSocket.OPEN)
      throw new PositronError("DATA_CHANNEL_BLOCKED");

    const streamId = this.nextId++;
    const state: MuxStreamState = {
      queue: [],
      opened: false,
      peerCredit: 0n,
      creditWaiters: [],
    };
    this.streams.set(streamId, state);

    const cancel = () => {
      if (this.streams.delete(streamId)) {
        state.failure ??= new PositronError("CANCELLED");
        state.openReject?.(state.failure);
        state.wake?.();
        for (const w of state.creditWaiters.splice(0)) w();
        if (this.socket?.readyState === WebSocket.OPEN) {
          this.socket.send(encodePb2Frame(PB2_KIND.CANCEL, streamId));
        }
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });

    const opened = new Promise<bigint>((resolve, reject) => {
      state.openResolve = resolve;
      state.openReject = reject;
    });
    ws.send(
      encodePb2Frame(
        PB2_KIND.OPEN,
        streamId,
        new TextEncoder().encode(JSON.stringify({ ticket: ticket.ticket })),
      ),
    );
    try {
      await opened;
    } catch (e) {
      signal?.removeEventListener("abort", cancel);
      throw e;
    }

    const client = this;
    return {
      streamId,
      async next() {
        while (!state.queue.length && !state.failure) {
          await new Promise<void>((r) => {
            state.wake = r;
          });
          state.wake = undefined;
        }
        const f = state.queue.shift();
        if (f) return f;
        signal?.removeEventListener("abort", cancel);
        throw state.failure ?? new PositronError("STREAM_CLOSED");
      },
      async sendData(chunk: Uint8Array, fin = false) {
        const need = BigInt(chunk.byteLength);
        while (state.peerCredit < need && !state.failure) {
          await new Promise<void>((r) => state.creditWaiters.push(r));
        }
        if (state.failure) throw state.failure;
        if (!client.socket || client.socket.readyState !== WebSocket.OPEN)
          throw new PositronError("STREAM_CLOSED");
        state.peerCredit -= need;
        client.socket.send(
          encodePb2Frame(
            PB2_KIND.DATA,
            streamId,
            chunk,
            fin ? PB2_FLAG_FIN : 0,
          ),
        );
      },
      sendEnd: () => {
        if (this.socket?.readyState === WebSocket.OPEN) {
          this.socket.send(encodePb2Frame(PB2_KIND.END, streamId));
        }
      },
      grantCredit: (bytes: number) => {
        if (bytes > 0 && this.socket?.readyState === WebSocket.OPEN) {
          this.socket.send(
            encodePb2Frame(
              PB2_KIND.CREDIT,
              streamId,
              undefined,
              0,
              BigInt(bytes),
            ),
          );
        }
      },
      cancel: () => {
        signal?.removeEventListener("abort", cancel);
        cancel();
      },
    };
  }
}

// ============================================================================
// Legacy PB1 Single-Stream Transport (Fallback for older runtimes)
// ============================================================================

function packet(
  kind: number,
  pos: bigint,
  data = new Uint8Array(0) as Uint8Array,
) {
  const buf = new Uint8Array(24 + data.length),
    v = new DataView(buf.buffer);
  v.setUint32(0, PB1_MAGIC, true);
  buf[4] = kind;
  v.setBigUint64(8, pos, true);
  v.setUint32(16, data.length, true);
  buf.set(data, 24);
  return buf;
}
async function openPb1(t: Ticket, signal?: AbortSignal) {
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
      v.getUint32(0, true) !== PB1_MAGIC ||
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

function downloadPb1(c: Awaited<ReturnType<typeof openPb1>>, ack = false) {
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

function downloadMux(stream: MuxStream, initialFin = false) {
  let done = initialFin;
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (done) {
        ctrl.close();
        return;
      }
      const f = await stream.next();
      if (f.kind === PB2_KIND.END) {
        done = true;
        ctrl.close();
        return;
      }
      if (f.kind !== PB2_KIND.DATA) throw new PositronError("INVALID_ARGUMENT");
      if (f.payload.byteLength > 0) {
        ctrl.enqueue(f.payload);
        stream.grantCredit(f.payload.byteLength);
      }
      if ((f.flags & PB2_FLAG_FIN) !== 0) {
        done = true;
        ctrl.close();
      }
    },
    cancel() {
      done = true;
      stream.cancel();
    },
  });
}

async function tryMux(
  mux: MuxClient | undefined,
  t: Ticket,
  signal?: AbortSignal,
) {
  if (!mux || !mux.canMultiplex) return undefined;
  try {
    return await mux.openStream(t, signal);
  } catch (e) {
    if (!mux.canMultiplex) return undefined;
    throw e;
  }
}

export async function readable(
  t: Ticket,
  signal?: AbortSignal,
  mux?: MuxClient,
) {
  const s = await tryMux(mux, t, signal);
  if (s) return downloadMux(s);
  return downloadPb1(await openPb1(t, signal));
}

function buildResponse(
  headJson: {
    status: number;
    contentType?: string;
    headers?: Record<string, string>;
  },
  body: ReadableStream<Uint8Array>,
  method: string,
) {
  const headers = new Headers(headJson.headers ?? {});
  if (headJson.contentType && !headers.has("content-type"))
    headers.set("Content-Type", headJson.contentType);
  if (
    method === "HEAD" ||
    headJson.status === 204 ||
    headJson.status === 205 ||
    headJson.status === 304
  ) {
    void body.cancel().catch(() => {});
    return new Response(null, { status: headJson.status, headers });
  }
  return new Response(body, { status: headJson.status, headers });
}

// The ticket fixes the method and URL. Credentials, headers and body never enter
// postMessage, the consent panel, the permission store or process arguments.
export async function networkResponse(
  t: Ticket,
  metaPayload: Uint8Array,
  streamBody?: Uint8Array | ReadableStream<Uint8Array>,
  method = "GET",
  signal?: AbortSignal,
  mux?: MuxClient,
) {
  const s = await tryMux(mux, t, signal);
  if (s) {
    try {
      if (!streamBody) {
        await s.sendData(metaPayload, true);
      } else {
        await s.sendData(metaPayload, false);
        if (streamBody instanceof Uint8Array) {
          if (streamBody.byteLength === 0) {
            s.sendEnd();
          } else {
            for (let i = 0; i < streamBody.byteLength; i += MAX_CHUNK) {
              const part = streamBody.subarray(i, i + MAX_CHUNK);
              const last = i + MAX_CHUNK >= streamBody.byteLength;
              await s.sendData(part, last);
            }
          }
        } else {
          const reader = streamBody.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              for (let i = 0; i < value.byteLength; i += MAX_CHUNK) {
                await s.sendData(value.subarray(i, i + MAX_CHUNK), false);
              }
            }
            s.sendEnd();
          } finally {
            reader.releaseLock();
          }
        }
      }
      const head = await s.next();
      if (head.kind !== PB2_KIND.DATA)
        throw new PositronError("INVALID_ARGUMENT");
      const meta = JSON.parse(new TextDecoder().decode(head.payload));
      s.grantCredit(head.payload.byteLength);
      const body = downloadMux(s, (head.flags & PB2_FLAG_FIN) !== 0);
      return buildResponse(meta, body, method);
    } catch (error) {
      s.cancel();
      throw error;
    }
  }

  // PB1 fallback
  const c = await openPb1(t, signal);
  try {
    c.send(1, metaPayload);
    if (streamBody) {
      c.advance(metaPayload.byteLength);
      await c.expect(2);
      if (streamBody instanceof Uint8Array) {
        for (let i = 0; i < streamBody.byteLength; i += MAX_CHUNK) {
          const part = streamBody.subarray(i, i + MAX_CHUNK);
          c.send(1, part);
          c.advance(part.byteLength);
          await c.expect(2);
        }
      } else {
        const reader = streamBody.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            for (let i = 0; i < value.byteLength; i += MAX_CHUNK) {
              const part = value.subarray(i, i + MAX_CHUNK);
              c.send(1, part);
              c.advance(part.byteLength);
              await c.expect(2);
            }
          }
        } finally {
          reader.releaseLock();
        }
      }
      c.send(3);
    }
    const head = await c.next();
    if (head[4] !== 1) throw new PositronError("INVALID_ARGUMENT");
    const meta = JSON.parse(new TextDecoder().decode(head.subarray(24)));
    c.advance(head.length - 24);
    const body = downloadPb1(c, true);
    return buildResponse(meta, body, method);
  } catch (error) {
    c.abort();
    throw error;
  }
}

export async function writable(
  t: Ticket,
  signal?: AbortSignal,
  mux?: MuxClient,
) {
  const s = await tryMux(mux, t, signal);
  if (s) {
    return new WritableStream<Uint8Array>({
      async write(b) {
        for (let i = 0; i < b.byteLength; i += MAX_CHUNK) {
          await s.sendData(b.subarray(i, i + MAX_CHUNK), false);
        }
      },
      async close() {
        s.sendEnd();
        try {
          const fin = await s.next();
          if (fin.kind !== PB2_KIND.END)
            throw new PositronError("COMMIT_UNKNOWN");
        } catch (e) {
          if (
            e instanceof PositronError &&
            ["IO_ERROR", "REVOKED", "CANCELLED"].includes(e.code)
          )
            throw e;
          throw new PositronError("COMMIT_UNKNOWN");
        }
      },
      abort: () => s.cancel(),
    });
  }

  const c = await openPb1(t, signal);
  return new WritableStream<Uint8Array>({
    async write(b) {
      for (let i = 0; i < b.length; i += MAX_CHUNK) {
        const part = b.subarray(i, i + MAX_CHUNK);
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
