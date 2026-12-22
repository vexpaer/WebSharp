export type PermissionMode = "ask" | "auto" | "full";

export type ThemeMode = "dark" | "light" | "system";

export type WidthMode = "compact" | "comfortable" | "wide" | "full";

export type FontSizeMode = "sm" | "md" | "lg";

export type ReasoningEffort = "default" | "low" | "medium" | "high";

export type TempPreset = "default" | "precise" | "balanced" | "creative";

export type SendKeyMode = "enter" | "ctrl_enter";

export type AuthMode = "api" | "gpt";

export type AgentPrefs = {
  authMode: AuthMode;
  computerUseEnabled: boolean;
  theme: ThemeMode;
  permission: PermissionMode;
  width: WidthMode;
  fontSize: FontSizeMode;
  maxRounds: number;
  commandTimeoutSec: number;
  autoFoldTurn: boolean;
  mergeReads: boolean;
  guardDangerous: boolean;
  streamEnabled: boolean;
  reasoningEffort: ReasoningEffort;
  tempPreset: TempPreset;
  sendKey: SendKeyMode;
  compactThreshold: number; // 0 = off, else percentage e.g. 85
  autoCompact: boolean;
  storageDir: string;
};

export const DEFAULT_PREFS: AgentPrefs = {
  authMode: "api",
  computerUseEnabled: false,
  theme: "dark",
  permission: "ask",
  width: "comfortable",
  fontSize: "md",
  maxRounds: 24,
  commandTimeoutSec: 120,
  autoFoldTurn: true,
  mergeReads: true,
  guardDangerous: true,
  streamEnabled: true,
  reasoningEffort: "default",
  tempPreset: "default",
  sendKey: "enter",
  compactThreshold: 85,
  autoCompact: false,
  storageDir: "",
};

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
  imageDataUrl?: string;
};

export type CompactMeta = {
  kind: "compact";
  sourceCount?: number;
};

export type SwarmMeta = {
  kind: "swarm";
  views: { role: string; content: string }[];
};

export type ReportMeta = {
  kind: "report";
  turnDurationMs?: number;
};

export type MsgMeta = ToolMeta | CompactMeta | SwarmMeta | ReportMeta;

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
  imageDataUrl?: string;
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
  imageDataUrl?: string;
};

export type WorkEntry =
  | {
      kind: "thinking";
      id: string;
      text: string;
      durationMs?: number;
      active?: boolean;
    }
  | {
      kind: "note";
      id: string;
      content: string;
    }
  | {
      kind: "tool";
      step: TimelineStep;
    }
  | {
      kind: "explore_group";
      id: string;
      steps: TimelineStep[];
    };

export type TimelineItem =
  | { kind: "user"; index: number; msg: Msg }
  | {
      kind: "assistant";
      index: number;
      msg: Msg;
    }
  | {
      kind: "compact";
      index: number;
      msg: Msg;
    }
  | {
      kind: "turn_work";
      id: string;
      entries: WorkEntry[];
      live: boolean;
      direct: boolean;
      completedReport: boolean;
      turnDurationMs?: number;
      startedAt?: number;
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
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

export function formatWorkedDuration(ms?: number): string {
  if (!ms || ms < 1000) return "1s";
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec ? `${min}m ${sec}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin ? `${hr}h ${remMin}m` : `${hr}h`;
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

  if (toolName === "computer_screenshot") {
    if (denied)
      return { verb: "已拒绝截屏", target: "桌面画面", isFile: false };
    if (running) return { verb: "正在截取", target: "桌面画面", isFile: false };
    if (failed) return { verb: "截屏失败", target: "桌面画面", isFile: false };
    return { verb: "截取了", target: "桌面画面", isFile: false };
  }

  if (toolName === "computer_mouse") {
    const act = String(args.action || "click");
    const pos =
      args.x !== undefined && args.y !== undefined
        ? ` (${args.x}, ${args.y})`
        : "";
    const target = `${act}${pos}`;
    if (denied) return { verb: "已拒绝鼠标", target, isFile: false };
    if (running) return { verb: "正在操作鼠标", target, isFile: false };
    if (failed) return { verb: "鼠标操作失败", target, isFile: false };
    return { verb: "鼠标操作", target, isFile: false };
  }

  if (toolName === "computer_keyboard") {
    const act = String(args.action || "type");
    const detail =
      act === "type"
        ? compactCommand(String(args.text || ""), 36)
        : act === "hotkey" && Array.isArray(args.keys)
          ? args.keys.join("+")
          : String(args.key || "");
    if (denied) return { verb: "已拒绝键盘", target: detail, isFile: false };
    if (running) return { verb: "正在输入", target: detail, isFile: false };
    if (failed) return { verb: "键盘输入失败", target: detail, isFile: false };
    return { verb: "键盘操作", target: detail, isFile: false };
  }

  if (toolName === "computer_windows") {
    const act = String(args.action || "list");
    const target =
      act === "focus" ? String(args.title || "窗口") : "桌面窗口列表";
    if (denied) return { verb: "已拒绝窗口", target, isFile: false };
    if (running)
      return {
        verb: act === "focus" ? "正在聚焦" : "正在枚举",
        target,
        isFile: false,
      };
    if (failed) return { verb: "窗口操作失败", target, isFile: false };
    return {
      verb: act === "focus" ? "聚焦了窗口" : "获取了",
      target,
      isFile: false,
    };
  }

  if (toolName === "computer_ui_tree") {
    if (denied)
      return { verb: "已拒绝读取", target: "窗口控件树", isFile: false };
    if (running)
      return { verb: "正在读取", target: "窗口控件树", isFile: false };
    if (failed)
      return { verb: "读取控件树失败", target: "窗口控件树", isFile: false };
    return { verb: "读取了", target: "窗口控件树", isFile: false };
  }

  return {
    verb: running ? "正在调用" : failed ? "调用失败" : "调用了",
    target: toolName,
    isFile: false,
  };
}

function isExploreTool(step: TimelineStep): boolean {
  return (
    ["read", "list", "search"].includes(step.toolName) && step.status === "done"
  );
}

function compressEntries(raw: WorkEntry[], mergeReads: boolean): WorkEntry[] {
  if (!mergeReads) return raw;
  const out: WorkEntry[] = [];
  let buf: TimelineStep[] = [];
  const flush = () => {
    if (!buf.length) return;
    if (buf.length >= 2) {
      out.push({
        kind: "explore_group",
        id: "eg-" + buf[0].id,
        steps: buf,
      });
    } else {
      out.push({ kind: "tool", step: buf[0] });
    }
    buf = [];
  };
  for (const entry of raw) {
    if (entry.kind === "tool" && isExploreTool(entry.step)) {
      buf.push(entry.step);
    } else {
      flush();
      out.push(entry);
    }
  }
  flush();
  return out;
}

export function summarizeWorkEntries(
  entries: WorkEntry[],
  opts: {
    completedReport: boolean;
    turnDurationMs?: number;
    live: boolean;
  },
): {
  headline: string;
  detail: string;
  kind: "edit" | "shell" | "explore" | "think" | "mixed";
  failedCount: number;
  running: boolean;
  totalAdded: number;
  totalRemoved: number;
  totalMs: number;
} {
  let failedCount = 0;
  let totalAdded = 0;
  let totalRemoved = 0;
  let sumMs = 0;
  let thinkingCount = 0;
  let commandCount = 0;
  let exploreCount = 0;
  const editedFiles = new Set<string>();
  let runningLabel = "";
  let running = opts.live;

  const inspectStep = (s: TimelineStep) => {
    if (s.status === "running" || s.status === "pending_approval") {
      running = true;
      const d = describeStep(s);
      runningLabel = `${d.verb} ${d.target}`.trim();
    }
    if (s.status === "error" || s.status === "denied") failedCount++;
    if (s.diff) {
      totalAdded += s.diff.added;
      totalRemoved += s.diff.removed;
    }
    if (s.durationMs) sumMs += s.durationMs;
    if (s.toolName === "edit" || s.toolName === "write") {
      editedFiles.add(String(s.args.path || s.diff?.path || s.id));
    } else if (s.toolName === "shell") {
      commandCount++;
    } else {
      exploreCount++;
    }
  };

  for (const e of entries) {
    if (e.kind === "thinking") {
      thinkingCount++;
      if (e.durationMs) sumMs += e.durationMs;
      if (e.active) {
        running = true;
        runningLabel = "正在思考…";
      }
    } else if (e.kind === "tool") {
      inspectStep(e.step);
    } else if (e.kind === "explore_group") {
      for (const s of e.steps) inspectStep(s);
    }
  }

  const totalMs = opts.turnDurationMs || sumMs;
  const kind: "edit" | "shell" | "explore" | "think" | "mixed" =
    editedFiles.size > 0
      ? "edit"
      : commandCount > 0
        ? "shell"
        : exploreCount > 0
          ? "explore"
          : thinkingCount > 0
            ? "think"
            : "mixed";

  const parts: string[] = [];
  if (editedFiles.size > 0) parts.push(`修改 ${editedFiles.size} 个文件`);
  if (exploreCount > 0) parts.push(`查阅 ${exploreCount} 项`);
  if (commandCount > 0) parts.push(`运行 ${commandCount} 条命令`);
  if (!parts.length && thinkingCount > 0)
    parts.push(`思考 ${thinkingCount} 次`);

  const detail = parts.join(" · ");

  if (running) {
    return {
      headline: runningLabel || "正在执行任务…",
      detail,
      kind,
      failedCount,
      running: true,
      totalAdded,
      totalRemoved,
      totalMs,
    };
  }

  if (opts.completedReport) {
    const dur = formatWorkedDuration(totalMs);
    return {
      headline: `Worked for ${dur}`,
      detail,
      kind,
      failedCount,
      running: false,
      totalAdded,
      totalRemoved,
      totalMs,
    };
  }

  return {
    headline: detail || `执行了 ${entries.length} 项操作`,
    detail: "",
    kind,
    failedCount,
    running: false,
    totalAdded,
    totalRemoved,
    totalMs,
  };
}

export function buildTimeline(
  messages: Msg[],
  liveSteps: LiveStep[],
  opts: {
    mergeReads?: boolean;
    liveReasoning?: string;
    busy?: boolean;
    turnStartedAt?: number;
  } = {},
): TimelineItem[] {
  const mergeReads = opts.mergeReads ?? true;
  const items: TimelineItem[] = [];
  const toolResults = new Map<string, Msg>();
  for (const m of messages) {
    if (m.role === "tool" && m.tool_call_id) {
      toolResults.set(m.tool_call_id, m);
    }
  }

  const consumedToolIds = new Set<string>();

  // Split messages into turns anchored at each user message (and leading compact events)
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.role === "system") {
      i++;
      continue;
    }
    if (m.role === "assistant" && m.meta?.kind === "compact") {
      items.push({ kind: "compact", index: i, msg: m });
      i++;
      continue;
    }
    if (m.role === "user") {
      items.push({ kind: "user", index: i, msg: m });
      i++;
      // Collect all non-user messages belonging to this turn
      const turnStartIdx = i;
      while (
        i < messages.length &&
        messages[i].role !== "user" &&
        !(
          messages[i].role === "assistant" &&
          messages[i].meta?.kind === "compact"
        )
      ) {
        i++;
      }
      const turnMsgs = messages.slice(turnStartIdx, i);
      const isLastTurn = i >= messages.length;

      // Identify the final assistant report of this turn (last assistant with text & no tool_calls)
      let finalRelIdx = -1;
      for (let k = turnMsgs.length - 1; k >= 0; k--) {
        const tm = turnMsgs[k];
        if (
          tm.role === "assistant" &&
          !tm.tool_calls?.length &&
          tm.content.trim()
        ) {
          finalRelIdx = k;
          break;
        }
      }

      const rawEntries: WorkEntry[] = [];
      let isDirectOnly = turnMsgs.length > 0;
      let hasAnyTool = false;

      const pushStep = (step: TimelineStep) => {
        hasAnyTool = true;
        if (!step.direct) isDirectOnly = false;
        rawEntries.push({ kind: "tool", step });
      };

      for (let k = 0; k < turnMsgs.length; k++) {
        const tm = turnMsgs[k];
        const absIdx = turnStartIdx + k;
        if (tm.role === "system") continue;

        if (tm.role === "tool") {
          if (tm.tool_call_id && consumedToolIds.has(tm.tool_call_id)) continue;
          const meta = tm.meta?.kind === "tool" ? tm.meta : undefined;
          const inferred = inferToolOk(
            meta?.toolName || "tool",
            tm.content,
            meta,
          );
          pushStep({
            id: tm.tool_call_id || `orphan-${absIdx}`,
            toolName: meta?.toolName || "tool",
            rawArgs: meta?.args ? JSON.stringify(meta.args) : "",
            args: meta?.args || {},
            status: inferred.denied ? "denied" : inferred.ok ? "done" : "error",
            output: tm.content,
            exitCode: inferred.exitCode,
            durationMs: meta?.durationMs,
            diff: meta?.diff,
            direct: meta?.direct,
            imageDataUrl: meta?.imageDataUrl,
          });
          continue;
        }

        if (tm.role === "assistant") {
          // Fold reasoning into the turn's unified work entries (even for the final report!)
          if (tm.reasoning?.trim()) {
            isDirectOnly = false;
            rawEntries.push({
              kind: "thinking",
              id: `think-${absIdx}`,
              text: tm.reasoning.trim(),
              durationMs: tm.reasoningMs,
            });
          }

          // Intermediate prose before the final report also folds into the work tray!
          if (k !== finalRelIdx && tm.content.trim()) {
            isDirectOnly = false;
            rawEntries.push({
              kind: "note",
              id: `note-${absIdx}`,
              content: tm.content.trim(),
            });
          }

          if (tm.tool_calls?.length) {
            for (const call of tm.tool_calls) {
              consumedToolIds.add(call.id);
              const resultMsg = toolResults.get(call.id);
              const args = safeParseArgs(call.function.arguments);
              if (resultMsg) {
                const meta =
                  resultMsg.meta?.kind === "tool" ? resultMsg.meta : undefined;
                const inferred = inferToolOk(
                  call.function.name,
                  resultMsg.content,
                  meta,
                );
                pushStep({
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
                  imageDataUrl: meta?.imageDataUrl,
                });
              } else {
                const live = liveSteps.find((s) => s.id === call.id);
                pushStep({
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
                  imageDataUrl: live?.imageDataUrl,
                });
              }
            }
          }
        }
      }

      // Include any in-flight live steps or live reasoning on the last turn
      if (isLastTurn) {
        if (opts.liveReasoning?.trim()) {
          isDirectOnly = false;
          rawEntries.push({
            kind: "thinking",
            id: "live-think",
            text: opts.liveReasoning.trim(),
            active: true,
          });
        }
        const unseenLive = liveSteps.filter(
          (ls) => !consumedToolIds.has(ls.id),
        );
        for (const ls of unseenLive) {
          pushStep({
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
            imageDataUrl: ls.imageDataUrl,
          });
        }
      }

      const finalMsg = finalRelIdx >= 0 ? turnMsgs[finalRelIdx] : null;
      const reportMeta =
        finalMsg?.meta?.kind === "report" ? finalMsg.meta : undefined;
      const turnLive =
        isLastTurn &&
        (Boolean(opts.busy) ||
          rawEntries.some(
            (e) =>
              (e.kind === "thinking" && e.active) ||
              (e.kind === "tool" &&
                (e.step.status === "running" ||
                  e.step.status === "pending_approval")),
          ));

      if (rawEntries.length > 0) {
        const compressed = compressEntries(rawEntries, mergeReads);
        items.push({
          kind: "turn_work",
          id: `turn-${turnStartIdx}`,
          entries: compressed,
          live: turnLive,
          direct: hasAnyTool && isDirectOnly && !finalMsg,
          completedReport: Boolean(finalMsg) && !turnLive,
          turnDurationMs: reportMeta?.turnDurationMs,
          startedAt: turnLive ? opts.turnStartedAt : undefined,
        });
      }

      if (finalMsg) {
        items.push({
          kind: "assistant",
          index: turnStartIdx + finalRelIdx,
          msg: finalMsg,
        });
      }
      continue;
    }

    // Standalone assistant/tool messages without a preceding user message
    if (m.role === "assistant" && m.content.trim()) {
      items.push({ kind: "assistant", index: i, msg: m });
    }
    i++;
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
