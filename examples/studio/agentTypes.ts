export type PermissionMode = "ask" | "auto" | "full";

export type ThemeMode = "dark" | "light" | "system";

export type Tool = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type DiffInfo = {
  path: string;
  added: number;
  removed: number;
  patch: string;
  before: string | null;
  after: string;
  created?: boolean;
};

export type ToolMeta = {
  kind: "tool";
  toolName: string;
  args?: Record<string, unknown>;
  ok: boolean;
  exitCode?: number | string;
  durationMs?: number;
  denied?: boolean;
  direct?: boolean;
  diff?: DiffInfo;
};

export type CompactMeta = {
  kind: "compact";
  sourceCount?: number;
};

export type SwarmMeta = {
  kind: "swarm";
  views: { role: string; content: string }[];
};

export type MsgMeta = ToolMeta | CompactMeta | SwarmMeta;

export type Msg = {
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  reasoning?: string;
  reasoningMs?: number;
  tool_calls?: Tool[];
  tool_call_id?: string;
  meta?: MsgMeta;
};

export type Thread = {
  id: string;
  title: string;
  messages: Msg[];
  goal?: string;
  usage?: { count: number; model: string; url: string };
  updatedAt?: number;
  cwd?: string;
  pinned?: boolean;
};

export type Model = {
  id: string;
  context_length?: number;
  context_window?: number;
  max_input_tokens?: number;
};

export type LiveStep = {
  id: string;
  call: Tool;
  status: "pending_approval" | "running" | "done" | "error" | "denied";
  startedAt: number;
  durationMs?: number;
  output: string;
  exitCode?: number | string;
  diff?: DiffInfo;
  direct?: boolean;
};

export type TimelineStep = {
  id: string;
  toolName: string;
  rawArgs: string;
  args: Record<string, unknown>;
  status: "pending_approval" | "running" | "done" | "error" | "denied";
  output: string;
  exitCode?: number | string;
  durationMs?: number;
  diff?: DiffInfo;
  direct?: boolean;
};

export type TimelineItem =
  | { kind: "user"; index: number; msg: Msg }
  | {
      kind: "assistant";
      index: number;
      msg: Msg;
      isLast: boolean;
    }
  | {
      kind: "compact";
      index: number;
      msg: Msg;
      isLast: boolean;
    }
  | {
      kind: "activity";
      id: string;
      steps: TimelineStep[];
      live: boolean;
      direct: boolean;
    };

export const PERMISSION_INFO: Record<
  PermissionMode,
  { label: string; short: string; desc: string }
> = {
  ask: {
    label: "Ask",
    short: "Ask",
    desc: "每次调用本地工具前均需手动确认",
  },
  auto: {
    label: "Auto",
    short: "Auto",
    desc: "工作区内读取、搜索与文件编辑自动执行，终端命令与越界访问仍需确认",
  },
  full: {
    label: "Full Access",
    short: "Full Access",
    desc: "本会话自动执行全部本地工具与 PowerShell 命令，跳过确认弹窗",
  },
};

export function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function baseName(path: string): string {
  const clean = String(path || "").replace(/[\\/]+$/, "");
  if (!clean) return "";
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

export function compactCommand(cmd: string, max = 78): string {
  const oneLine = String(cmd || "")
    .replace(/\s+/g, " ")
    .trim();
  if (oneLine.length <= max) return oneLine;
  return oneLine.slice(0, max - 1) + "…";
}

export function formatDuration(ms?: number): string {
  if (!ms || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

export function inferToolOk(
  toolName: string,
  content: string,
  meta?: ToolMeta,
): { ok: boolean; exitCode?: number | string; denied?: boolean } {
  if (meta) {
    return {
      ok: meta.ok,
      exitCode: meta.exitCode,
      denied: meta.denied,
    };
  }
  if (content === "用户拒绝了操作") {
    return { ok: false, denied: true };
  }
  if (toolName === "shell") {
    const match = content.match(/\nexit\s+([^\s]+)\s*$/);
    if (match) {
      const code = match[1];
      const num = Number(code);
      const exitCode = Number.isNaN(num) ? code : num;
      return { ok: exitCode === 0, exitCode };
    }
  }
  if (
    /^(Error|错误|无法|请先选择工作区|不支持的操作|未找到匹配|文件不存在)/i.test(
      content.trim(),
    )
  ) {
    return { ok: false };
  }
  return { ok: true };
}

export function describeStep(step: TimelineStep): {
  verb: string;
  target: string;
  isFile: boolean;
} {
  const { toolName, args, status } = step;
  const running = status === "running" || status === "pending_approval";
  const failed = status === "error";
  const denied = status === "denied";

  if (toolName === "shell") {
    const cmd = compactCommand(String(args.command || ""));
    if (denied) return { verb: "已拒绝命令", target: cmd, isFile: false };
    if (running)
      return {
        verb: status === "pending_approval" ? "等待批准命令" : "正在运行",
        target: cmd,
        isFile: false,
      };
    if (failed) return { verb: "命令失败", target: cmd, isFile: false };
    return { verb: "运行了", target: cmd, isFile: false };
  }

  if (toolName === "edit" || toolName === "write") {
    const file = baseName(String(args.path || step.diff?.path || "")) || "文件";
    const isCreate = toolName === "write" && step.diff?.created !== false;
    if (denied) return { verb: "已拒绝写入", target: file, isFile: true };
    if (running)
      return {
        verb:
          status === "pending_approval"
            ? isCreate
              ? "等待批准新建"
              : "等待批准编辑"
            : isCreate
              ? "正在新建"
              : "正在编辑",
        target: file,
        isFile: true,
      };
    if (failed) return { verb: "编辑失败", target: file, isFile: true };
    return {
      verb: isCreate ? "创建了" : "编辑了",
      target: file,
      isFile: true,
    };
  }

  if (toolName === "read") {
    const file = baseName(String(args.path || "")) || "文件";
    const range =
      args.start_line || args.end_line
        ? ` (${args.start_line || 1}-${args.end_line || "EOF"})`
        : "";
    if (denied) return { verb: "已拒绝读取", target: file, isFile: true };
    if (running)
      return { verb: "正在读取", target: file + range, isFile: true };
    if (failed) return { verb: "读取失败", target: file, isFile: true };
    return { verb: "读取了", target: file + range, isFile: true };
  }

  if (toolName === "list") {
    const dir = baseName(String(args.path || "")) || "工作区";
    if (denied) return { verb: "已拒绝浏览", target: dir, isFile: false };
    if (running) return { verb: "正在浏览目录", target: dir, isFile: false };
    if (failed) return { verb: "浏览失败", target: dir, isFile: false };
    return { verb: "浏览了目录", target: dir, isFile: false };
  }

  if (toolName === "search") {
    const pat = compactCommand(String(args.pattern || ""), 42);
    if (denied) return { verb: "已拒绝搜索", target: pat, isFile: false };
    if (running) return { verb: "正在搜索", target: pat, isFile: false };
    if (failed) return { verb: "搜索失败", target: pat, isFile: false };
    return { verb: "搜索了", target: pat, isFile: false };
  }

  return {
    verb: running ? "正在调用" : failed ? "调用失败" : "调用了",
    target: toolName,
    isFile: false,
  };
}

export function summarizeActivity(steps: TimelineStep[]): {
  label: string;
  kind: "edit" | "shell" | "explore" | "mixed";
  failedCount: number;
  running: boolean;
  totalAdded: number;
  totalRemoved: number;
} {
  const runningStep = steps.find(
    (s) => s.status === "running" || s.status === "pending_approval",
  );
  const failedCount = steps.filter(
    (s) => s.status === "error" || s.status === "denied",
  ).length;
  let totalAdded = 0;
  let totalRemoved = 0;

  const editedFiles = new Set<string>();
  let commandCount = 0;
  let exploreCount = 0;

  for (const s of steps) {
    if (s.diff) {
      totalAdded += s.diff.added;
      totalRemoved += s.diff.removed;
    }
    if (s.toolName === "edit" || s.toolName === "write") {
      editedFiles.add(String(s.args.path || s.diff?.path || s.id));
    } else if (s.toolName === "shell") {
      commandCount++;
    } else {
      exploreCount++;
    }
  }

  const kind: "edit" | "shell" | "explore" | "mixed" =
    editedFiles.size > 0 && commandCount === 0 && exploreCount === 0
      ? "edit"
      : commandCount > 0 && editedFiles.size === 0 && exploreCount === 0
        ? "shell"
        : exploreCount > 0 && editedFiles.size === 0 && commandCount === 0
          ? "explore"
          : editedFiles.size > 0
            ? "edit"
            : commandCount > 0
              ? "shell"
              : "mixed";

  if (runningStep) {
    const desc = describeStep(runningStep);
    const prefix = steps.length > 1 ? `(${steps.length} 步) ` : "";
    return {
      label: `${prefix}${desc.verb} ${desc.target}`.trim(),
      kind,
      failedCount,
      running: true,
      totalAdded,
      totalRemoved,
    };
  }

  if (steps.length === 1) {
    const s = steps[0];
    const desc = describeStep(s);
    const label =
      s.toolName === "shell" && s.status === "done"
        ? `运行了 1 条命令 · ${compactCommand(String(s.args.command || ""), 48)}`
        : `${desc.verb} ${desc.target}`.trim();
    return {
      label,
      kind,
      failedCount,
      running: false,
      totalAdded,
      totalRemoved,
    };
  }

  const parts: string[] = [];
  if (editedFiles.size > 0) parts.push(`修改了 ${editedFiles.size} 个文件`);
  if (exploreCount > 0) parts.push(`查阅了 ${exploreCount} 项`);
  if (commandCount > 0) parts.push(`运行了 ${commandCount} 条命令`);
  if (!parts.length) parts.push(`执行了 ${steps.length} 项操作`);
  if (failedCount > 0) parts.push(`${failedCount} 项异常`);

  return {
    label: parts.join("，"),
    kind,
    failedCount,
    running: false,
    totalAdded,
    totalRemoved,
  };
}

export function buildTimeline(
  messages: Msg[],
  liveSteps: LiveStep[],
): TimelineItem[] {
  const items: TimelineItem[] = [];
  const toolResults = new Map<string, Msg>();
  for (const m of messages) {
    if (m.role === "tool" && m.tool_call_id) {
      toolResults.set(m.tool_call_id, m);
    }
  }

  const consumedToolIds = new Set<string>();
  const lastIndex = messages.length - 1;

  const pushActivitySteps = (
    id: string,
    steps: TimelineStep[],
    live: boolean,
    direct: boolean,
  ) => {
    if (!steps.length) return;
    const prev = items[items.length - 1];
    if (prev && prev.kind === "activity" && !prev.direct && !direct) {
      prev.steps.push(...steps);
      prev.live = prev.live || live;
      return;
    }
    items.push({ kind: "activity", id, steps, live, direct });
  };

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "system") continue;

    if (m.role === "user") {
      items.push({ kind: "user", index: i, msg: m });
      continue;
    }

    if (m.role === "tool") {
      if (m.tool_call_id && consumedToolIds.has(m.tool_call_id)) continue;
      const meta = m.meta?.kind === "tool" ? m.meta : undefined;
      const inferred = inferToolOk(meta?.toolName || "tool", m.content, meta);
      const step: TimelineStep = {
        id: m.tool_call_id || `orphan-${i}`,
        toolName: meta?.toolName || "tool",
        rawArgs: meta?.args ? JSON.stringify(meta.args) : "",
        args: meta?.args || {},
        status: inferred.denied ? "denied" : inferred.ok ? "done" : "error",
        output: m.content,
        exitCode: inferred.exitCode,
        durationMs: meta?.durationMs,
        diff: meta?.diff,
        direct: meta?.direct,
      };
      pushActivitySteps(`orphan-${i}`, [step], false, !!meta?.direct);
      continue;
    }

    if (m.role === "assistant") {
      if (m.meta?.kind === "compact") {
        items.push({
          kind: "compact",
          index: i,
          msg: m,
          isLast: i === lastIndex,
        });
        continue;
      }

      const hasVisibleText = Boolean(m.content?.trim() || m.reasoning?.trim());
      if (hasVisibleText) {
        items.push({
          kind: "assistant",
          index: i,
          msg: m,
          isLast: i === lastIndex && !m.tool_calls?.length,
        });
      }

      if (m.tool_calls?.length) {
        const steps: TimelineStep[] = [];
        let isDirectGroup = false;
        for (const call of m.tool_calls) {
          consumedToolIds.add(call.id);
          const resultMsg = toolResults.get(call.id);
          const args = safeParseArgs(call.function.arguments);
          if (resultMsg) {
            const meta =
              resultMsg.meta?.kind === "tool" ? resultMsg.meta : undefined;
            if (meta?.direct) isDirectGroup = true;
            const inferred = inferToolOk(
              call.function.name,
              resultMsg.content,
              meta,
            );
            steps.push({
              id: call.id,
              toolName: call.function.name,
              rawArgs: call.function.arguments,
              args: meta?.args || args,
              status: inferred.denied
                ? "denied"
                : inferred.ok
                  ? "done"
                  : "error",
              output: resultMsg.content,
              exitCode: inferred.exitCode,
              durationMs: meta?.durationMs,
              diff: meta?.diff,
              direct: meta?.direct,
            });
          } else {
            const live = liveSteps.find((s) => s.id === call.id);
            if (live?.direct) isDirectGroup = true;
            steps.push({
              id: call.id,
              toolName: call.function.name,
              rawArgs: call.function.arguments,
              args,
              status: live ? live.status : "running",
              output: live?.output || "",
              exitCode: live?.exitCode,
              durationMs: live?.durationMs,
              diff: live?.diff,
              direct: live?.direct,
            });
          }
        }
        pushActivitySteps(
          `act-${i}`,
          steps,
          steps.some(
            (s) => s.status === "running" || s.status === "pending_approval",
          ),
          isDirectGroup,
        );
      }
    }
  }

  // Append any live steps not yet committed to thread.messages
  const unseenLive = liveSteps.filter((ls) => !consumedToolIds.has(ls.id));
  if (unseenLive.length) {
    const steps: TimelineStep[] = unseenLive.map((ls) => ({
      id: ls.id,
      toolName: ls.call.function.name,
      rawArgs: ls.call.function.arguments,
      args: safeParseArgs(ls.call.function.arguments),
      status: ls.status,
      output: ls.output,
      exitCode: ls.exitCode,
      durationMs: ls.durationMs,
      diff: ls.diff,
      direct: ls.direct,
    }));
    pushActivitySteps(
      `live-${unseenLive[0].id}`,
      steps,
      steps.some(
        (s) => s.status === "running" || s.status === "pending_approval",
      ),
      unseenLive.every((s) => s.direct),
    );
  }

  return items;
}

export function collectThreadDiffs(messages: Msg[]): DiffInfo[] {
  const byPath = new Map<string, DiffInfo>();
  for (const m of messages) {
    if (m.role === "tool" && m.meta?.kind === "tool" && m.meta.diff) {
      const d = m.meta.diff;
      const existing = byPath.get(d.path);
      if (!existing) {
        byPath.set(d.path, { ...d });
      } else {
        byPath.set(d.path, {
          path: d.path,
          before: existing.before,
          after: d.after,
          created: existing.created,
          added: existing.added + d.added,
          removed: existing.removed + d.removed,
          patch: d.patch,
        });
      }
    }
  }
  return Array.from(byPath.values());
}
