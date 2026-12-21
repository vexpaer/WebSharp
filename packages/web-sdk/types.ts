export type JobState =
  | "queued"
  | "starting"
  | "running"
  | "stopping"
  | "exited"
  | "failed"
  | "cancelled"
  | "detached"
  | "unknown";
/** Jobs end with the session unless persistent execution is explicitly requested. */
export type Lifetime = "persistent" | "session";
export type Offset = string; // non-negative decimal integer
export type Env = Record<string, string | null>; // null deletes inherited key
export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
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
  stop(options?: { force?: boolean; graceMs?: number }): Promise<JobInfo>;
}
export interface Terminal extends Job {
  resize(cols: number, rows: number): Promise<void>;
}
export type FileSelection =
  | { kind: "file"; access: "read" | "readwrite" }
  | { kind: "directory"; access: "read" | "readwrite" | "create" };
export interface PathRef {
  path?: string;
  resourceId?: string;
  relative?: string;
}
export interface FileEntry {
  name: string;
  kind: "file" | "directory" | "other";
  size?: Offset;
  modifiedAt?: string;
  relative?: string;
}
export interface FileStat extends FileEntry {
  createdAt?: string;
  identity?: string;
}
export type NetworkOptions = {
  /** Optional bearer token. Transmitted with the body after permission is granted. */
  bearer?: string;
  signal?: AbortSignal;
} & ({ method?: "GET"; body?: never } | { method: "POST"; body: string });

export interface Session {
  info(): Promise<{
    origin: string;
    mode: "full" | "limited" | "basic";
    capabilities: string[];
  }>;
  disconnect(): Promise<void>;
  network: {
    /** Native HTTPS or loopback HTTP. Each method and URL is separately authorized. */
    fetch(url: string | URL, options?: NetworkOptions): Promise<Response>;
  };
  process: {
    spawn(options: SpawnOptions, call?: CallOptions): Promise<Job>;
    shell(options: ShellOptions, call?: CallOptions): Promise<Job>;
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
      call?: CallOptions,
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
    stat(ref: PathRef): Promise<FileStat>;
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
    ): AsyncIterable<unknown>;
  };
  services: {
    launch(options: ServiceLaunch, call?: CallOptions): Promise<Service>;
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
  process: SpawnOptions;
  protocol: "stdio-framed-v1" | "registered-loopback-v1";
  startupTimeoutMs?: number; // default 15 s, configurable
}
export interface ServiceInfo {
  id: string;
  jobId: string;
  state: JobState;
  protocol: ServiceLaunch["protocol"];
  version?: string;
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
  version: string | null;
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
