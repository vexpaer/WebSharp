import type { PermissionGroup } from "./categories";

export type AuditSource =
  | "once"
  | "remembered"
  | "policy"
  | "implicit"
  | "full"
  | "denied";

export type AuditEntry = {
  schema: 2;
  id: string;
  time: number;
  site: string;
  category: PermissionGroup;
  op: string;
  detail: string;
  outcome: AuditSource;
};

const VALID_SOURCES = new Set<AuditSource>([
  "once",
  "remembered",
  "policy",
  "implicit",
  "full",
  "denied",
]);

export function normalizeAuditSource(raw: unknown): AuditSource {
  if (typeof raw === "string" && VALID_SOURCES.has(raw as AuditSource)) {
    return raw as AuditSource;
  }
  if (raw === "deny") return "denied";
  if (raw === "rule") return "remembered";
  return "implicit";
}

function basenameOf(raw: string): string {
  const parts = raw.replace(/\\/g, "/").split("/").filter(Boolean);
  const last = parts[parts.length - 1] ?? "";
  return last.slice(0, 48);
}

function redactPathRef(ref: unknown): string {
  if (!ref || typeof ref !== "object") return "";
  const r = ref as { root?: unknown; path?: unknown };
  const rawRoot = typeof r.root === "string" ? r.root : "";
  const rootLabel =
    rawRoot === "app"
      ? "workspace"
      : rawRoot === "cache"
        ? "cache"
        : rawRoot === "host"
          ? "host"
          : rawRoot.startsWith("selection:")
            ? "selection"
            : rawRoot.startsWith("artifact:")
              ? "artifact"
              : rawRoot || "path";
  const rel = typeof r.path === "string" ? basenameOf(r.path) : "";
  return rel ? `${rootLabel}/${rel}` : rootLabel;
}

function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return u.origin === "null" ? "[redacted-url]" : u.origin;
  } catch {
    return "[redacted-url]";
  }
}

/**
 * Summarize an operation's parameters without storing sensitive query strings,
 * user credentials, full local directory trees, or shell command arguments.
 */
export function redactAuditDetail(op: string, params: unknown): string {
  const p = (params && typeof params === "object" ? params : {}) as Record<
    string,
    any
  >;

  if (op === "network.open") {
    const method =
      typeof p.method === "string" ? p.method.toUpperCase() : "GET";
    const url = typeof p.url === "string" ? redactUrl(p.url) : "[redacted-url]";
    return `${method} ${url}`;
  }

  if (op === "artifact.ensure") {
    const url = typeof p.url === "string" ? redactUrl(p.url) : "";
    const sha =
      typeof p.sha256 === "string" ? `sha256:${p.sha256.slice(0, 12)}` : "";
    return [url, sha].filter(Boolean).join(" · ") || op;
  }

  if (op === "artifact.remove" || op === "artifact.list") {
    const sha =
      typeof p.sha256 === "string" ? `sha256:${p.sha256.slice(0, 12)}` : "";
    return sha || op;
  }

  if (op === "fs.select") {
    const kind = typeof p.kind === "string" ? p.kind : "item";
    const access = typeof p.access === "string" ? p.access : "read";
    return `${kind} · ${access}`;
  }

  if (op === "fs.move") {
    const from = redactPathRef(p.from);
    const to = redactPathRef(p.to);
    return from || to ? `${from || "path"} → ${to || "path"}` : op;
  }

  if (op.startsWith("fs.") && p.ref) {
    const target = redactPathRef(p.ref);
    return target || op;
  }

  if (
    op === "process.shell" ||
    op === "terminal.open" ||
    op === "process.spawn" ||
    op === "service.launch"
  ) {
    const proc =
      op === "service.launch" && p.process && typeof p.process === "object"
        ? (p.process as Record<string, any>)
        : p;
    if (typeof proc.shell === "string" && proc.shell) {
      return `shell: ${proc.shell.slice(0, 24)}`;
    }
    if (typeof proc.executable === "string" && proc.executable) {
      return `bin: ${basenameOf(proc.executable)}`;
    }
    if (proc.executable && typeof proc.executable === "object") {
      return `bin: ${redactPathRef(proc.executable)}`;
    }
    return op;
  }

  if (op === "environment.resolve" && typeof p.tool === "string") {
    return `tool: ${basenameOf(p.tool)}`;
  }

  return op;
}

/**
 * Redact site identifier for audit storage/export: strips query/hash on URLs
 * and strips user directory prefixes from local file paths.
 */
export function redactAuditSite(site: string): string {
  if (!site) return "";
  if (site.startsWith("sha256:")) return site.slice(0, 15);
  if (site.startsWith("file:")) {
    try {
      const u = new URL(site);
      return basenameOf(decodeURIComponent(u.pathname)) || "local.html";
    } catch {
      return basenameOf(site) || "local.html";
    }
  }
  try {
    const u = new URL(site);
    return u.host || site;
  } catch {
    return site.replace(/^https?:\/\//, "").split(/[/?#]/)[0] || site;
  }
}

// Older free-form details may contain signed URLs, local paths or commands.
// Use the same projection before rendering/export and during disk migration.
export function readAuditEntries(raw: unknown): AuditEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e) => e && typeof e.op === "string" && typeof e.site === "string")
    .map((e): AuditEntry => ({
      schema: 2,
      id: e.id,
      time: e.time,
      category: e.category,
      op: e.op,
      site: e.schema === 2 ? e.site : redactAuditSite(e.site),
      detail: e.schema === 2 ? e.detail : e.op,
      outcome: normalizeAuditSource(e.outcome),
    }));
}

export type AuditStorage = {
  get: (keys: string[]) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

export type AuditRecorderOptions = {
  storage: AuditStorage;
  maxEntries?: number;
  flushDelayMs?: number;
  flushThreshold?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  now?: () => number;
  uuid?: () => string;
};

/**
 * Bounded in-memory ring buffer with debounced batch persistence and serialized
 * flush/clear/pause operations (O(1) queue depth, no race on clear).
 *
 * If initial hydration fails, persisted storage is NEVER overwritten with an
 * unhydrated buffer or default paused=false; a backoff retry is scheduled.
 */
export function createAuditRecorder(opts: AuditRecorderOptions) {
  const maxEntries = opts.maxEntries ?? 200;
  const flushDelayMs = opts.flushDelayMs ?? 300;
  const flushThreshold = opts.flushThreshold ?? 25;
  const retryBaseDelayMs = opts.retryBaseDelayMs ?? 1000;
  const retryMaxDelayMs = opts.retryMaxDelayMs ?? 30_000;
  const now = opts.now ?? (() => Date.now());
  const uuid = opts.uuid ?? (() => crypto.randomUUID());

  let hydrated = false;
  let hydrating: Promise<boolean> | null = null;
  let buffer: AuditEntry[] = [];
  let paused = false;
  let dirtyLog = false;
  let dirtyPaused = false;
  let dirtyCount = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempts = 0;
  let flushing: Promise<void> | null = null;
  let disposed = false;
  // Tracks explicit mutations performed before initial hydration completes so
  // hydrate never overwrites a newer clear/pause, and failed hydration never
  // clobbers unknown keys.
  let clearedBeforeHydrate = false;
  let pendingClearWrite = false;
  let pausedOverride: boolean | undefined;
  // Until the first read, events preceding the first explicit control change
  // belong to the on-disk policy. Later events follow the user's new choice.
  const undecided = new Set<AuditEntry>();

  function resolvePending(wasPaused: boolean) {
    if (wasPaused && undecided.size) {
      buffer = buffer.filter((entry) => !undecided.has(entry));
      if (!buffer.length && !pendingClearWrite) {
        dirtyLog = false;
        dirtyCount = 0;
      }
    }
    undecided.clear();
  }

  function clearTimers() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  }

  function scheduleRetry() {
    if (disposed || retryTimer) return;
    const delay = Math.min(
      retryMaxDelayMs,
      retryBaseDelayMs * 2 ** Math.min(retryAttempts, 6),
    );
    retryAttempts++;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void flush();
    }, delay);
  }

  async function ensureHydrated(): Promise<boolean> {
    if (hydrated) return true;
    if (!hydrating) {
      hydrating = opts.storage
        .get(["auditLog", "auditPaused"])
        .then((stored) => {
          retryAttempts = 0;
          const wasPaused = stored.auditPaused === true;
          resolvePending(wasPaused);
          paused = pausedOverride ?? wasPaused;
          if (!clearedBeforeHydrate) {
            const existing = readAuditEntries(stored.auditLog);
            const migrationPending = Array.isArray(stored.auditLog) &&
              stored.auditLog.some((e) => e?.schema !== 2);
            dirtyLog ||= migrationPending;
            buffer = [...buffer, ...existing].slice(0, maxEntries);
          }
          pendingClearWrite = false;
          hydrated = true;
          return true;
        })
        .catch(() => false)
        .finally(() => {
          hydrating = null;
        });
    }
    return hydrating;
  }

  function scheduleFlush() {
    if (disposed || retryTimer) return;
    if (dirtyCount >= flushThreshold) {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      void flush();
      return;
    }
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = undefined;
        void flush();
      }, flushDelayMs);
    }
  }

  // A newer click can dirty a key between a successful write and the
  // previous caller resuming. Acknowledge the specific snapshot written.
  let clearRevision = 0, savedClear = 0;
  let pauseRevision = 0, savedPause = 0;
  async function persist(payload: Record<string, unknown>) {
    const logAt = clearRevision;
    const pauseAt = pauseRevision;
    await opts.storage.set(payload);
    if ("auditLog" in payload) savedClear = logAt;
    if ("auditPaused" in payload) savedPause = pauseAt;
  }

  async function flush(): Promise<void> {
    if (disposed) return;
    clearTimers();
    while (flushing) {
      await flushing;
      if (!dirtyLog && !dirtyPaused) return;
      clearTimers();
    }
    flushing = (async () => {
      const ok = await ensureHydrated();
      if (!ok) {
        // Never overwrite persisted history or paused state when initial read fails.
        // Only persist keys explicitly overridden by the user (clear / setPaused).
        const explicit: Record<string, unknown> = {};
        const wroteExplicitLog = pendingClearWrite;
        const targetPaused = pausedOverride;
        const wroteExplicitPaused = targetPaused !== undefined && dirtyPaused;
        if (wroteExplicitLog) {
          explicit.auditLog = [];
        }
        if (wroteExplicitPaused) {
          // Writing a new pause flag destroys the old one. If we cannot
          // read it, discard only the events whose consent is unknown.
          resolvePending(true);
          explicit.auditPaused = targetPaused;
        }
        if (wroteExplicitLog || wroteExplicitPaused) {
          try {
            await persist(explicit);
            if (wroteExplicitLog && savedClear === clearRevision) {
              pendingClearWrite = false;
              if (buffer.length === 0) {
                dirtyLog = false;
                dirtyCount = 0;
              }
            }
            if (wroteExplicitPaused && savedPause === pauseRevision) {
              dirtyPaused = false;
            }
          } catch {
            // Keep dirty flags set and fall through to retry.
          }
        }
        scheduleRetry();
        return;
      }

      while (dirtyLog || dirtyPaused) {
        const writeLog = dirtyLog;
        const writePaused = dirtyPaused;
        dirtyLog = false;
        dirtyPaused = false;
        dirtyCount = 0;
        const payload: Record<string, unknown> = {};
        if (writeLog) payload.auditLog = buffer.slice(0, maxEntries);
        if (writePaused) payload.auditPaused = paused;
        try {
          await persist(payload);
          retryAttempts = 0;
        } catch {
          dirtyLog = dirtyLog || writeLog;
          dirtyPaused = dirtyPaused || writePaused;
          scheduleRetry();
          break;
        }
      }
    })();
    try {
      await flushing;
    } finally {
      flushing = null;
    }
  }

  function record(input: {
    site: string;
    category: PermissionGroup;
    op: string;
    params: unknown;
    outcome: AuditSource;
  }) {
    if (paused) return;
    const entry: AuditEntry = {
      schema: 2,
      id: uuid(),
      time: now(),
      site: redactAuditSite(input.site),
      category: input.category,
      op: input.op,
      detail: redactAuditDetail(input.op, input.params),
      outcome: normalizeAuditSource(input.outcome),
    };
    if (!hydrated && pausedOverride === undefined) undecided.add(entry);
    buffer.unshift(entry);
    if (buffer.length > maxEntries) undecided.delete(buffer.pop()!);
    dirtyLog = true;
    dirtyCount++;
    scheduleFlush();
  }

  async function clear(): Promise<void> {
    const revision = ++clearRevision;
    if (!hydrated) {
      clearedBeforeHydrate = true;
      pendingClearWrite = true;
    }
    undecided.clear();
    buffer = [];
    dirtyLog = true;
    dirtyCount = 0;
    await flush();
    if (savedClear < revision) throw Error("AUDIT_CLEAR_PENDING");
  }

  async function setPaused(next: boolean): Promise<void> {
    const revision = ++pauseRevision;
    paused = next;
    pausedOverride = next;
    dirtyPaused = true;
    await flush();
    if (savedPause < revision) throw Error("AUDIT_PAUSE_PENDING");
  }

  function snapshot(): {
    entries: AuditEntry[];
    paused: boolean;
    hydrated: boolean;
  } {
    return { entries: buffer.slice(), paused, hydrated };
  }

  function dispose() {
    disposed = true;
    clearTimers();
  }

  return { record, flush, clear, setPaused, snapshot, dispose };
}
