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
export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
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
export interface ShellOptions
  extends Omit<SpawnOptions, "executable" | "args"> {
  shell: "powershell" | "cmd" | "bash" | "wsl";
  command: string;
  distribution?: string; // optional WSL distro
}
export interface JobInfo {
  shell?: ShellOptions["shell"];
  id: string;
  state: JobState;
  pid?: number;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number;
  reason?: string;
  lifetime: Lifetime;
  outputTruncated: boolean;
}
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
export type FileSelection =
  | { kind: "file"; access: "read" | "readwrite" }
  | { kind: "directory"; access: "read" | "readwrite" | "create" };
export interface PathRef {
  path: string;
}
export interface FileEntry {
  name: string;
  kind: "file" | "directory" | "other";
  size?: Offset;
  modifiedAt?: string;
}

export type NetworkOptions = {
  /** Optional bearer token. Transmitted with the body after permission is granted. */
  bearer?: string;
  signal?: AbortSignal;
} & ({ method?: "GET"; body?: never } | { method: "POST"; body: string });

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
    /** Native HTTPS or loopback HTTP. Each method and URL is separately authorized. */
    fetch(url: string | URL, options?: NetworkOptions): Promise<Response>;
  };
  process: {
    spawn(options: SpawnOptions, call?: LaunchOptions): Promise<Job>;
    shell(options: ShellOptions, call?: LaunchOptions): Promise<Job>;
  };
  terminal: {
    open(
      options: {
        shell: ShellOptions["shell"];
        cwd?: string;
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
  process: Omit<SpawnOptions, "stdin">;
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
