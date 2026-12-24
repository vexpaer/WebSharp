export class WebSharpError extends Error {
  constructor(
    public code: string,
    message = code,
    public requestId?: string,
  ) {
    super(message);
  }
}
export interface Ticket {
  ticket: string;
}
export interface MuxTicket extends Ticket {
  url: string;
  sessionId: string;
}

const MAX_CHUNK = 1048576;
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
    throw new WebSharpError("INVALID_ARGUMENT");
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
    throw new WebSharpError("INVALID_ARGUMENT");
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const len = v.getUint32(12, true);
  if (
    v.getUint32(0, true) !== PB2_MAGIC ||
    (buf[5] & ~PB2_FLAG_FIN) !== 0 ||
    v.getUint16(6, true) !== 0 ||
    len !== buf.byteLength - 24
  )
    throw new WebSharpError("INVALID_ARGUMENT");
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
 */
export class MuxClient {
  private socket?: WebSocket;
  private connecting?: Promise<void>;
  private nextId = 1;
  private streams = new Map<number, MuxStreamState>();
  private closed = false;

  constructor(private readonly fetchTicket: () => Promise<MuxTicket>) {}

  private teardown(code: string) {
    const err = new WebSharpError(code);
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
    if (this.closed) throw new WebSharpError("SESSION_EXPIRED");
    if (this.socket?.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const ticket = await this.fetchTicket();
      if (!/^ws:\/\/127\.0\.0\.1:\d+\/mux$/.test(ticket.url)) {
        throw new WebSharpError("DATA_CHANNEL_BLOCKED");
      }
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(ticket.url);
        ws.binaryType = "arraybuffer";
        let ready = false;
        const fail = (code: string) => {
          const err = new WebSharpError(code);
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
      const err = new WebSharpError(code);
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
    if (signal?.aborted) throw new WebSharpError("CANCELLED");
    await this.ensureConnected();
    const ws = this.socket;
    if (!ws || ws.readyState !== WebSocket.OPEN)
      throw new WebSharpError("DATA_CHANNEL_BLOCKED");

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
        state.failure ??= new WebSharpError("CANCELLED");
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
        throw state.failure ?? new WebSharpError("STREAM_CLOSED");
      },
      async sendData(chunk: Uint8Array, fin = false) {
        const need = BigInt(chunk.byteLength);
        while (state.peerCredit < need && !state.failure) {
          await new Promise<void>((r) => state.creditWaiters.push(r));
        }
        if (state.failure) throw state.failure;
        if (!client.socket || client.socket.readyState !== WebSocket.OPEN)
          throw new WebSharpError("STREAM_CLOSED");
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
      if (f.kind !== PB2_KIND.DATA) throw new WebSharpError("INVALID_ARGUMENT");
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

export async function readable(
  t: Ticket,
  signal: AbortSignal | undefined,
  mux: MuxClient,
) {
  return downloadMux(await mux.openStream(t, signal));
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
  streamBody: undefined | Uint8Array | ReadableStream<Uint8Array>,
  method = "GET",
  signal: AbortSignal | undefined,
  mux: MuxClient,
) {
  const s = await mux.openStream(t, signal);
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
      throw new WebSharpError("INVALID_ARGUMENT");
    const meta = JSON.parse(new TextDecoder().decode(head.payload));
    s.grantCredit(head.payload.byteLength);
    const body = downloadMux(s, (head.flags & PB2_FLAG_FIN) !== 0);
    return buildResponse(meta, body, method);
  } catch (error) {
    s.cancel();
    throw error;
  }
}

export async function writable(
  t: Ticket,
  signal: AbortSignal | undefined,
  mux: MuxClient,
) {
  const s = await mux.openStream(t, signal);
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
          throw new WebSharpError("COMMIT_UNKNOWN");
      } catch (e) {
        if (
          e instanceof WebSharpError &&
          ["IO_ERROR", "REVOKED", "CANCELLED"].includes(e.code)
        )
          throw e;
        throw new WebSharpError("COMMIT_UNKNOWN");
      }
    },
    abort: () => s.cancel(),
  });
}
