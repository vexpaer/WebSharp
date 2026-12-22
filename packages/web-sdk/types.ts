export type JobState =
  | "running"
  | "stopping"
  | "exited"
  | "cancelled"
  | "unknown";
/** Jobs end with the session unless persistent execution is explicitly requested. */
export type Lifetime = "persistent" | "session";
export type Offset = string; // non-negative decimal integer
export type Env = Record<string, string | null>; // null deletes inherited key
export interface CompanionConfig {
  /** Loopback `ws://127.0.0.1:<port>/companion` or `wss://` relay endpoint. */
  url: string;
  /** User-paired authentication token issued by the Positron Companion app. */
  token: string;
}
export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface ConnectOptions extends CallOptions {
  /** Optional mobile Companion bridge for browsers without extension support (e.g., Android Chrome/Edge/Opera). */
  companion?: CompanionConfig;
}
export interface LaunchOptions extends CallOptions {
  operationKey?: string;
}
export interface SpawnOptions {
  executable: string;
  args?: string[];
  cwd?: string;
  env?: Env;
  inheritEnv?: boolean;
  lifetime?: Lifetime;
  stdin?: "pipe" | "closed";
  timeoutMs?: number;
  window?: "default" | "native";
}
export type ShellKind = "powershell" | "cmd" | "bash" | "wsl" | "sh" | "zsh";
export interface ShellOptions
  extends Omit<SpawnOptions, "executable" | "args"> {
  shell: ShellKind;
  command: string;
  distribution?: string; // optional WSL distro
}
export type SandboxMode = "sandbox" | "unsandboxed";
export type ArtifactFormat = "raw" | "zip";
export interface ArtifactEnsureOptions {
  url: string | URL;
  sha256: string;
  format?: ArtifactFormat;
  filename?: string;
  proxy?: "direct" | "system";
}
export interface ArtifactInfo {
  ref: PathRef;
  sha256: string;
  format: ArtifactFormat;
  bytes: Offset;
  cached: boolean;
  lastUsedAt?: string;
}
export type ProcIo = "pipes" | "pty" | "framed";
export interface ProcStartOptions {
  executable?: string | PathRef;
  args?: string[];
  shell?: ShellKind;
  command?: string;
  distribution?: string;
  cwd?: string | PathRef;
  env?: Env;
  inheritEnv?: boolean;
  io?: ProcIo;
  cols?: number;
  rows?: number;
  lifetime?: Lifetime;
  /** Reuses an already-running process for the same app with the same key. */
  singletonKey?: string;
  stdin?: "pipe" | "closed";
  timeoutMs?: number;
  window?: "default" | "native";
}
export interface JobInfo {
  shell?: ShellKind;
  id: string;
  state: JobState;
  pid?: number;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number;
  reason?: string;
  lifetime: Lifetime;
  outputTruncated: boolean;
  io?: ProcIo;
  sandboxMode?: SandboxMode;
  singletonKey?: string;
  reused?: boolean;
  protocol?: ServiceLaunch["protocol"];
  jobId?: string;
}
export type ProcInfo = JobInfo;
export interface OutputEvent {
  channel: "stdout" | "stderr" | "pty";
  offset: Offset;
  bytes: Uint8Array;
}
export interface Job {
  id: string;
  info(): Promise<JobInfo>;
  wait(options?: CallOptions): Promise<JobInfo>;
  output(options?: {
    channel?: OutputEvent["channel"];
    from?: Offset;
    follow?: boolean;
    signal?: AbortSignal;
  }): AsyncIterable<OutputEvent>;
  write(bytes: Uint8Array | string): Promise<void>;
  openStdin(signal?: AbortSignal): Promise<WritableStream<Uint8Array>>;
  closeStdin(): Promise<void>;
  stop(options?: { force?: boolean }): Promise<JobInfo>;
}
export interface Terminal extends Job {
  resize(cols: number, rows: number): Promise<void>;
}
export interface Proc extends Terminal {
  openChannel(options?: CallOptions): Promise<{
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  }>;
  forget(): Promise<void>;
}
export type FileSelection =
  | { kind: "file"; access: "read" | "readwrite" }
  | { kind: "directory"; access: "read" | "readwrite" | "create" };
export type PathRoot =
  | "app"
  | "cache"
  | "host"
  | `selection:${string}`
  | `artifact:${string}`;
export interface PathRef {
  /** Omit for legacy host paths; set to `"app"`, `"cache"`, `"selection:<id>"`, `"artifact:<sha256>"`, or `"host"`. */
  root?: PathRoot;
  path: string;
  /** Returned by `fs.select()` so apps can address items portably via `root: "selection:<selectionId>"`. */
  selectionId?: string;
}
export type FileOpenMode = "read" | "readwrite" | "create" | "truncate";
export interface FileHandle {
  readonly id: string;
  readonly size: Offset;
  readAt(
    offset: Offset | number,
    length: number,
    call?: CallOptions,
  ): Promise<{ bytes: Uint8Array; eof: boolean }>;
  writeAt(
    offset: Offset | number,
    data: Uint8Array | string,
    options?: {
      sync?: boolean;
      truncate?: Offset | number;
      signal?: AbortSignal;
    },
  ): Promise<{ bytesWritten: number; size: Offset }>;
  close(): Promise<void>;
}
export interface FileEntry {
  name: string;
  kind: "file" | "directory" | "other";
  size?: Offset;
  modifiedAt?: string;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
export type NetworkBody = string | Uint8Array | ReadableStream<Uint8Array>;
export interface NetworkOptions {
  method?: HttpMethod;
  /** Safe request headers. Forbidden headers (`Cookie`, `Host`, `Origin`, `Proxy-*`, `Sec-*`) are rejected. */
  headers?: Record<string, string>;
  /** Optional bearer token. Transmitted with the body after permission is granted. */
  bearer?: string;
  body?: NetworkBody;
  /** `"error"` (default) rejects 3xx; `"same-origin"` follows up to 5 same-origin redirects. */
  redirect?: "error" | "same-origin";
  /** `"direct"` (default) disables proxies; `"system"` uses OS proxy for non-loopback HTTPS. */
  proxy?: "direct" | "system";
  signal?: AbortSignal;
}

export type AppIdentity =
  | { mode: "https" }
  | {
      mode: "unsigned";
      sha256?: string;
      hasRemoteScripts?: boolean;
      contentChanged?: boolean;
      previousSha256?: string;
      migratedFrom?: string;
    }
  | {
      mode: "signed";
      appId: string;
      pubKey?: string;
      fingerprint: string;
      sha256?: string;
      fileSha256?: string;
      hasRemoteScripts?: boolean;
    }
  | {
      mode: "invalid_signature";
      appId?: string | null;
      sha256?: string;
      reason?: string;
    };

export interface SessionInfo {
  origin: string;
  mode: "full" | "basic";
  /** OS kernel isolation level (`"sandbox"` by default; only toggleable in Dashboard). */
  sandboxMode?: SandboxMode;
  /** True when a mobile container is actively paired to a desktop Positron relay. */
  relayConnected?: boolean;
  /** Operations implemented by the runtime. Each request still needs authorization. */
  capabilities: string[];
  protocolVersion?: number;
  runtimeVersion?: string;
  platform?: string;
  identity?: AppIdentity;
}

export interface ProbeResult {
  available: boolean;
  extensionInstalled: boolean;
  hostConnected: boolean;
  protocolVersion?: number;
  runtimeVersion?: string;
  platform?: string;
  mode?: "full" | "basic" | "blocked";
  sandboxMode?: SandboxMode;
  relayConnected?: boolean;
  identity?: AppIdentity;
  capabilities?: string[];
  reason?: string;
}

export type SessionEventMap = {
  state: { refresh: boolean };
  close: { reason?: string };
  revoked: { refresh: boolean };
};

export interface Session {
  info(): Promise<SessionInfo>;
  /** Synchronously checks whether an operation is supported by the connected runtime. */
  has(capability: string): boolean;
  /** Subscribes to session lifecycle events (`state`, `close`, `revoked`). Returns an unsubscribe function. */
  on<K extends keyof SessionEventMap>(
    event: K,
    listener: (payload: SessionEventMap[K]) => void,
  ): () => void;
  disconnect(): Promise<void>;
  network: {
    /** Native HTTPS or loopback HTTP with streaming bodies, safe headers, and controlled redirects. */
    fetch(url: string | URL, options?: NetworkOptions): Promise<Response>;
  };
  /** Decentralized content-addressed read-only artifact cache (`artifact:<sha256>`). */
  artifact: {
    ensure(
      options: ArtifactEnsureOptions,
      call?: CallOptions,
    ): Promise<ArtifactInfo>;
    remove(sha256: string): Promise<void>;
    list(): Promise<ArtifactInfo[]>;
  };
  /** Unified process, terminal, job, and framed-service primitive with optional `singletonKey` reuse. */
  proc: {
    start(options: ProcStartOptions, call?: LaunchOptions): Promise<Proc>;
    list(options?: {
      cursor?: string;
      limit?: number;
    }): Promise<{ items: ProcInfo[]; next?: string }>;
    get(id: string): Promise<Proc>;
    forget(id: string): Promise<void>;
  };
  process: {
    spawn(options: SpawnOptions, call?: LaunchOptions): Promise<Job>;
    shell(options: ShellOptions, call?: LaunchOptions): Promise<Job>;
  };
  terminal: {
    open(
      options: {
        shell: ShellKind;
        cwd?: string | PathRef;
        env?: Env;
        cols: number;
        rows: number;
        lifetime?: Lifetime;
        distribution?: string;
      },
      call?: LaunchOptions,
    ): Promise<Terminal>;
  };
  jobs: {
    list(options?: {
      cursor?: string;
      limit?: number;
    }): Promise<{ items: JobInfo[]; next?: string }>;
    get(id: string): Promise<Job>;
    forget(id: string): Promise<void>;
  };
  fs: {
    /** Ask for access, then let the user pick a local item for this page. */
    select(options: FileSelection): Promise<PathRef>;
    /** Build a portable child `PathRef` relative to a virtual or picked root. */
    child(parent: PathRef, relativePath: string): PathRef;
    /** Open a 4-step random-access file handle (`open / readAt / writeAt / close`). */
    open(
      ref: PathRef,
      options?: { mode?: FileOpenMode; signal?: AbortSignal },
    ): Promise<FileHandle>;
    stat(ref: PathRef): Promise<FileEntry>;
    list(
      ref: PathRef,
      options?: { cursor?: string; limit?: number },
    ): Promise<{ items: FileEntry[]; next?: string }>;
    read(
      ref: PathRef,
      options?: { offset?: Offset; length?: Offset; signal?: AbortSignal },
    ): Promise<ReadableStream<Uint8Array>>;
    write(
      ref: PathRef,
      options: { mode: "create" | "replace" | "append"; signal?: AbortSignal },
    ): Promise<WritableStream<Uint8Array>>;
    mkdir(ref: PathRef, options?: { recursive?: boolean }): Promise<void>;
    move(
      from: PathRef,
      to: PathRef,
      options?: { replace?: boolean },
    ): Promise<void>;
    remove(ref: PathRef, options?: { recursive?: boolean }): Promise<void>;
    watch(
      ref: PathRef,
      options?: { recursive?: boolean; signal?: AbortSignal },
    ): AsyncIterable<{ kind: string; paths?: string[] }>;
  };
  services: {
    launch(options: ServiceLaunch, call?: LaunchOptions): Promise<Service>;
    get(id: string): Promise<Service>;
    list(): Promise<ServiceInfo[]>;
  };
  environment: {
    inspect(): Promise<EnvironmentInfo>;
    resolve(tool: string): Promise<ToolInfo>;
  };
  system: {
    snapshot(): Promise<SystemSnapshot>;
    watch(signal?: AbortSignal): AsyncIterable<SystemSnapshot>;
  };
}
export interface ServiceLaunch {
  process: Omit<SpawnOptions, "stdin"> & { singletonKey?: string };
  protocol: "stdio-framed-v1";
}
export interface ServiceInfo {
  id: string;
  jobId: string;
  state: JobState;
  protocol: ServiceLaunch["protocol"];
}
export interface Service {
  id: string;
  info(): Promise<ServiceInfo>;
  openChannel(options?: CallOptions): Promise<{
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  }>;
  stop(options?: { force?: boolean }): Promise<JobInfo>;
}

export interface ToolInfo {
  name: string;
  available: boolean;
  resolvedPath: string | null;
  reason: string | null;
}
export interface EnvironmentInfo {
  platform: string;
  arch: string;
  runtimeVersion: string;
  osVersion: string;
  tools: ToolInfo[];
  gpu: unknown[];
}
export interface SystemSnapshot {
  timestamp: string;
  sampleIntervalMs: number;
  cpu: { logicalCores: number; usage: number | null };
  memory: { usedBytes: string; totalBytes: string };
  gpu: { name: string; engineUtilization: number | null }[];
  gpuStatus: string;
}
