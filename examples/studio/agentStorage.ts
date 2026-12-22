import type { Session } from "@positron/sdk";
import { type AgentPrefs, type Thread, DEFAULT_PREFS } from "./agentTypes";
import { L } from "./i18n";

const PREFS_KEY = "agent.prefs.v1";
const INDEX_FILE = "positron-agent-threads.json";

export type DiskBundle = {
  version: 1;
  exportedAt: string;
  threads: Thread[];
};

export function loadPrefs(): AgentPrefs {
  let raw: Partial<AgentPrefs> = {};
  try {
    raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
  } catch {
    raw = {};
  }
  const legacyTheme = localStorage.getItem("agent.theme");
  const legacyPerm = localStorage.getItem("agent.permission");

  return {
    ...DEFAULT_PREFS,
    ...(legacyTheme === "dark" ||
    legacyTheme === "light" ||
    legacyTheme === "system"
      ? { theme: legacyTheme }
      : {}),
    ...(legacyPerm === "ask" || legacyPerm === "auto" || legacyPerm === "full"
      ? { permission: legacyPerm }
      : {}),
    ...raw,
    // Always default to unlimited steps unless explicitly changed via new schema
    maxRounds: 0,
  };
}

export function savePrefs(prefs: AgentPrefs) {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  localStorage.setItem("agent.theme", prefs.theme);
  localStorage.setItem("agent.permission", prefs.permission);
}

function joinPath(dir: string, file: string): string {
  const clean = dir.replace(/[\\/]+$/, "");
  const sep = clean.includes("\\") ? "\\" : "/";
  return clean + sep + file;
}

export function buildBackupBundle(threads: Thread[]): DiskBundle {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    threads,
  };
}

export function parseBackupBundle(text: string): Thread[] {
  const parsed = JSON.parse(text);
  const arr = Array.isArray(parsed) ? parsed : parsed?.threads;
  if (!Array.isArray(arr)) {
    throw Error(
      L(
        "备份文件格式无效，缺少 threads 数组",
        "Invalid backup file: missing threads array",
      ),
    );
  }
  const valid = arr.filter(
    (t: any): t is Thread =>
      t &&
      typeof t.id === "string" &&
      typeof t.title === "string" &&
      Array.isArray(t.messages),
  );
  if (!valid.length) {
    throw Error(
      L(
        "文件中没有可恢复的对话记录",
        "No recoverable conversation threads found in file",
      ),
    );
  }
  return valid;
}

export function mergeThreads(existing: Thread[], incoming: Thread[]): Thread[] {
  const byId = new Map<string, Thread>();
  for (const t of existing) byId.set(t.id, t);
  for (const t of incoming) {
    const prev = byId.get(t.id);
    if (!prev || (t.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) {
      byId.set(t.id, t);
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
  );
}

export async function writeThreadsToDir(
  rt: Session,
  dir: string,
  threads: Thread[],
): Promise<string> {
  if (!dir.trim())
    throw Error(
      L("请先选择有效的本地保存目录", "Please select a valid local folder"),
    );
  const filePath = joinPath(dir, INDEX_FILE);
  const payload = JSON.stringify(buildBackupBundle(threads), null, 2);
  const w = (
    await rt.fs.write({ path: filePath }, { mode: "replace" })
  ).getWriter();
  await w.write(new TextEncoder().encode(payload));
  await w.close();
  return filePath;
}

export async function readThreadsFromDir(
  rt: Session,
  dir: string,
): Promise<Thread[]> {
  if (!dir.trim())
    throw Error(L("请选择有效的本地目录", "Please select a valid local folder"));
  const filePath = joinPath(dir, INDEX_FILE);
  const text = await new Response(await rt.fs.read({ path: filePath })).text();
  return parseBackupBundle(text);
}

export function estimateStorageBytes(threads: Thread[]): number {
  return new TextEncoder().encode(JSON.stringify(threads)).length;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
