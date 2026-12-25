import type { PermissionGroup } from "./categories";

export type AuditSource =
  | "once"
  | "remembered"
  | "policy"
  | "implicit"
  | "full"
  | "denied";

export type AuditEntry = {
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
    const path = u.pathname && u.pathname !== "/" ? u.pathname : "";
    const out = `${u.origin}${path}`;
    return out.length > 120 ? out.slice(0, 117) + "…" : out;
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

export type AuditStorage = {
  get: (keys: string[]) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

export type AuditRecorderOptions = {
  storage: AuditStorage;
  maxEntries?: number;
  flushDelayMs?: number;
  flushThreshold?: number;
  now?: () => number;
  uuid?: () => string;
};

/**
 * Bounded in-memory ring buffer with debounced batch persistence and serialized
 * flush/clear/pause operations (O(1) queue depth, no race on clear).
 */
export function createAuditRecorder(opts: AuditRecorderOptions) {
  const maxEntries = opts.maxEntries ?? 200;
  const flushDelayMs = opts.flushDelayMs ?? 300;
  const flushThreshold = opts.flushThreshold ?? 25;
  const now = opts.now ?? (() => Date.now());
  const uuid = opts.uuid ?? (() => crypto.randomUUID());

  let hydrated = false;
  let hydrating: Promise<void> | null = null;
  let buffer: AuditEntry[] = [];
  let paused = false;
  let dirty = false;
  let dirtyCount = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flushing: Promise<void> | null = null;
  // Tracks explicit mutations performed before initial hydration completes so
  // hydrate never overwrites a newer clear/pause/append.
  let clearedBeforeHydrate = false;
  let pausedOverride: boolean | undefined;

  async function ensureHydrated(): Promise<void> {
    if (hydrated) return;
    if (!hydrating) {
      hydrating = opts.storage
        .get(["auditLog", "auditPaused"])
        .then((stored) => {
          if (pausedOverride === undefined && typeof stored.auditPaused === "boolean") {
            paused = stored.auditPaused;
          }
          if (!clearedBeforeHydrate && Array.isArray(stored.auditLog)) {
            const existing = (stored.auditLog as AuditEntry[]).map((e) => ({
              ...e,
              outcome: normalizeAuditSource(e.outcome),
            }));
            // Prepend any entries already buffered while hydration was in flight.
            buffer = [...buffer, ...existing].slice(0, maxEntries);
          }
          hydrated = true;
        })
        .catch(() => {
          hydrated = true;
        })
        .finally(() => {
          hydrating = null;
        });
    }
    await hydrating;
  }

  function scheduleFlush() {
    if (dirtyCount >= flushThreshold) {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      void flush();
      return;
    }
    if (!timer) {
      timer = setTimeout(() => {
        timer = undefined;
        void flush();
      }, flushDelayMs);
    }
  }

  async function flush(): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (flushing) {
      await flushing;
      if (!dirty) return;
    }
    flushing = (async () => {
      await ensureHydrated();
      while (dirty) {
        dirty = false;
        dirtyCount = 0;
        const snapshot = buffer.slice(0, maxEntries);
        await opts.storage
          .set({ auditLog: snapshot, auditPaused: paused })
          .catch(() => {});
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
      id: uuid(),
      time: now(),
      site: redactAuditSite(input.site),
      category: input.category,
      op: input.op,
      detail: redactAuditDetail(input.op, input.params),
      outcome: normalizeAuditSource(input.outcome),
    };
    buffer.unshift(entry);
    if (buffer.length > maxEntries) buffer.length = maxEntries;
    dirty = true;
    dirtyCount++;
    scheduleFlush();
  }

  async function clear(): Promise<void> {
    clearedBeforeHydrate = true;
    buffer = [];
    dirty = true;
    dirtyCount = 0;
    await flush();
  }

  async function setPaused(next: boolean): Promise<void> {
    paused = next;
    pausedOverride = next;
    dirty = true;
    await flush();
  }

  function snapshot(): { entries: AuditEntry[]; paused: boolean } {
    return { entries: buffer.slice(), paused };
  }

  return { record, flush, clear, setPaused, snapshot };
}
