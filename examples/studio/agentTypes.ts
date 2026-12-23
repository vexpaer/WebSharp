import { L } from "./i18n";
import {
  type CuClickMarker,
  normalizeComputerActions,
  summarizeComputerActions,
} from "./agentComputerUse";

export type PermissionMode = "ask" | "auto" | "full";

export type ThemeMode = "dark" | "light" | "system";

export type WidthMode = "compact" | "comfortable" | "wide" | "full";

export type FontSizeMode = "sm" | "md" | "lg";

export type ReasoningEffort = "default" | "low" | "medium" | "high" | "xhigh";

export type TempPreset = "default" | "precise" | "balanced" | "creative";

export type SendKeyMode = "enter" | "ctrl_enter";

export type AuthMode = "api" | "gpt";

export type InspectorTab = "diff" | "agents" | "context" | "files";

export type AgentPrefs = {
  authMode: AuthMode;
  computerUseEnabled: boolean;
  theme: ThemeMode;
  permission: PermissionMode;
  width: WidthMode;
  fontSize: FontSizeMode;
  /** 0 means unlimited steps per turn. */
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
  maxRounds: 0,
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
  clickMarker?: CuClickMarker;
  subagentId?: string;
  workerName?: string;
};

export type CompactMeta = {
  kind: "compact";
  sourceCount?: number;
};

export type SwarmMeta = {
  kind: "swarm";
  title?: string;
  views: { role: string; name?: string; status?: string; content: string }[];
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

export type ThreadUsage = {
  count: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  messageCount?: number;
  model: string;
  url: string;
};

export type Thread = {
  id: string;
  title: string;
  messages: Msg[];
  goal?: string;
  usage?: ThreadUsage;
  updatedAt?: number;
  cwd?: string;
  pinned?: boolean;
  swarmMode?: boolean;
  cuMode?: boolean;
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
  clickMarker?: CuClickMarker;
  subagentId?: string;
  workerName?: string;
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
  clickMarker?: CuClickMarker;
  subagentId?: string;
  workerName?: string;
};

export type SubagentRun = {
  id: string;
  role: string;
  prompt: string;
  model: string;
  readOnly: boolean;
  status: "running" | "done" | "error" | "aborted";
  startedAt: number;
  endedAt?: number;
  streamText: string;
  streamReasoning: string;
  result: string;
  error?: string;
  steps: TimelineStep[];
  diffs: DiffInfo[];
};

export type SwarmWorkerState =
  | "working"
  | "waiting"
  | "done"
  | "errored"
  | "killed";

export type SwarmWorker = {
  id: string;
  name: string;
  role: string;
  brief: string;
  model: string;
  readOnly: boolean;
  state: SwarmWorkerState;
  startedAt: number;
  endedAt?: number;
  streamText: string;
  streamReasoning: string;
  result: string;
  error?: string;
  messages: Msg[];
  steps: TimelineStep[];
  diffs: DiffInfo[];
};

export type SwarmBoardPost = {
  id: string;
  from: string;
  to?: string;
  kind: "brief" | "update" | "result" | "message" | "system";
  content: string;
  timestamp: number;
};

export type SwarmSessionState = {
  active: boolean;
  title: string;
  workers: SwarmWorker[];
  board: SwarmBoardPost[];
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
      intermediate?: boolean;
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

export function getPermissionInfo(mode: PermissionMode): {
  label: string;
  short: string;
  desc: string;
} {
  if (mode === "auto") {
    return {
      label: "Auto",
      short: "Auto",
      desc: L(
        "工作区内读取、搜索与文件编辑自动执行，终端命令与越界访问仍需确认",
        "Auto-runs workspace reads, searches, and edits; shell commands and out-of-workspace ops require approval",
      ),
    };
  }
  if (mode === "full") {
    return {
      label: "Full Access",
      short: "Full Access",
      desc: L(
        "本会话自动执行全部本地工具与 Shell 命令，跳过确认弹窗",
        "Auto-runs all local tools and shell commands for this session without prompts",
      ),
    };
  }
  return {
    label: "Ask",
    short: "Ask",
    desc: L(
      "每次调用本地工具前均需手动确认",
      "Ask for approval before running any local tool",
    ),
  };
}

export function reasoningShortLabel(effort: ReasoningEffort): string {
  switch (effort) {
    case "low":
      return L("低", "Low");
    case "medium":
      return L("中", "Medium");
    case "high":
      return L("高", "High");
    case "xhigh":
      return L("极高", "Extra High");
    default:
      return L("默认", "Default");
  }
}

export function knownContextWindow(modelId: string): number | undefined {
  const m = (modelId || "").toLowerCase();
  if (!m) return undefined;
  if (/gemini-2|gemini-3|gemini-1\.5/.test(m)) return 1000000;
  if (/gpt-5\.3|gpt-5\.2|gpt-5\.1|gpt-5\b/.test(m)) return 272000;
  if (/\bo[134]\b|o3-|o4-/.test(m)) return 200000;
  if (/claude-/.test(m)) return 200000;
  if (/gpt-4\.1/.test(m)) return 1000000;
  if (/gpt-4o|gpt-4-turbo/.test(m)) return 128000;
  if (/deepseek-r1|deepseek-v3|deepseek-chat|deepseek-reasoner/.test(m))
    return 128000;
  if (/qwen3|qwen2\.5/.test(m)) return 131072;
  return undefined;
}

/** Accurate CJK/ASCII-aware token estimator without stringifying UI metadata. */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let ascii = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) cjk++;
    else ascii++;
  }
  // CJK averages ~1.5 chars/token (≈0.67 tok/char); English/code ~3.8 chars/token
  return Math.ceil(ascii / 3.8 + cjk * 0.7);
}

function estimateSingleWireMsg(m: Msg): {
  tokens: number;
  category: "system" | "user" | "assistant" | "tool";
  images: number;
} {
  let tokens = 4; // message envelope overhead
  let images = 0;
  if (m.content) tokens += estimateTextTokens(m.content);
  if (m.tool_calls?.length) {
    for (const tc of m.tool_calls) {
      tokens +=
        8 +
        estimateTextTokens(tc.function.name) +
        estimateTextTokens(tc.function.arguments || "");
    }
  }
  if (m.role === "tool" && m.meta?.kind === "tool" && m.meta.imageDataUrl) {
    // Vision tile cost for a ~1280x720 screenshot is ~1100 tokens, NOT raw base64 chars!
    tokens += 1105;
    images += 1;
  }
  const category =
    m.role === "system"
      ? "system"
      : m.role === "user"
        ? "user"
        : m.role === "tool"
          ? "tool"
          : "assistant";
  return { tokens, category, images };
}

export interface ContextBreakdown {
  systemTokens: number;
  toolsTokens: number;
  userTokens: number;
  assistantTokens: number;
  toolResultTokens: number;
  draftTokens: number;
  totalTokens: number;
  freeTokens: number;
  limit: number;
  pct: number;
  isExact: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  imageCount: number;
  messageCount: number;
}

export function computeContextBreakdown(params: {
  system: Msg;
  messages: Msg[];
  tools: readonly Record<string, unknown>[];
  toolsEnabled: boolean;
  prompt: string;
  files: File[];
  limit: number;
  usage?: ThreadUsage;
  model: string;
  endpointKey: string;
}): ContextBreakdown {
  const {
    system,
    messages,
    tools,
    toolsEnabled,
    prompt,
    files,
    usage,
    model,
    endpointKey,
  } = params;
  const limit = Math.max(1000, params.limit || 128000);

  let systemTokens = estimateSingleWireMsg(system).tokens;
  let toolsTokens = toolsEnabled
    ? estimateTextTokens(JSON.stringify(tools))
    : 0;
  let userTokens = 0;
  let assistantTokens = 0;
  let toolResultTokens = 0;
  let imageCount = 0;

  // Match wire pruning: only the latest 3 Computer Use screenshots are sent as Vision images
  const visionIdxList: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "tool" && m.meta?.kind === "tool" && m.meta.imageDataUrl) {
      visionIdxList.push(i);
    }
  }
  const activeVisionSet = new Set(visionIdxList.slice(-3));

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const est = estimateSingleWireMsg(m);
    const keepImg = activeVisionSet.has(i);
    const adjustedTokens =
      est.images > 0 && !keepImg ? Math.max(4, est.tokens - 1090) : est.tokens;
    if (keepImg) imageCount += est.images;
    if (est.category === "system") systemTokens += adjustedTokens;
    else if (est.category === "user") userTokens += adjustedTokens;
    else if (est.category === "assistant") assistantTokens += adjustedTokens;
    else toolResultTokens += adjustedTokens;
  }

  const draftTokens =
    estimateTextTokens(prompt) +
    files.reduce((n, f) => n + Math.ceil(f.size / 3.8), 0);

  const estimatedWireHistory =
    systemTokens + toolsTokens + userTokens + assistantTokens + toolResultTokens;

  const hasMatchingUsage =
    Boolean(usage?.count && usage.count > 0) &&
    usage?.model === model &&
    usage?.url === endpointKey &&
    (usage.messageCount === undefined || usage.messageCount <= messages.length);

  let historyTotal = estimatedWireHistory;
  let isExact = false;

  if (hasMatchingUsage && usage) {
    const snapIdx = usage.messageCount ?? messages.length;
    let deltaAfterSnap = 0;
    for (let i = snapIdx; i < messages.length; i++) {
      deltaAfterSnap += estimateSingleWireMsg(messages[i]).tokens;
    }
    historyTotal = usage.count + deltaAfterSnap;
    isExact = deltaAfterSnap === 0 && draftTokens === 0;

    // Proportionally reconcile category breakdown to match API-reported total
    if (estimatedWireHistory > 0 && historyTotal > 0) {
      const ratio = historyTotal / estimatedWireHistory;
      systemTokens = Math.round(systemTokens * ratio);
      toolsTokens = Math.round(toolsTokens * ratio);
      userTokens = Math.round(userTokens * ratio);
      assistantTokens = Math.round(assistantTokens * ratio);
      toolResultTokens = Math.max(
        0,
        historyTotal -
          systemTokens -
          toolsTokens -
          userTokens -
          assistantTokens,
      );
    }
  }

  const totalTokens = Math.max(0, historyTotal + draftTokens);
  const freeTokens = Math.max(0, limit - totalTokens);
  const pct = Math.min(100, Math.round((totalTokens / limit) * 1000) / 10);

  return {
    systemTokens,
    toolsTokens,
    userTokens,
    assistantTokens,
    toolResultTokens,
    draftTokens,
    totalTokens,
    freeTokens,
    limit,
    pct,
    isExact,
    inputTokens: hasMatchingUsage ? usage?.inputTokens : undefined,
    outputTokens: hasMatchingUsage ? usage?.outputTokens : undefined,
    cachedTokens: hasMatchingUsage ? usage?.cachedTokens : undefined,
    imageCount,
    messageCount: messages.length,
  };
}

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
  if (content === "用户拒绝了操作" || content === "User denied the action") {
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

  if (toolName === "subagent") {
    const role = String(args.role || L("子代理", "Subagent"));
    if (denied)
      return { verb: L("已拒绝子代理", "Denied subagent"), target: role, isFile: false };
    if (running)
      return { verb: L("子代理运行中", "Running subagent"), target: role, isFile: false };
    if (failed)
      return { verb: L("子代理失败", "Subagent failed"), target: role, isFile: false };
    return { verb: L("子代理完成", "Subagent finished"), target: role, isFile: false };
  }

  if (toolName === "swarm") {
    const act = String(args.action || "status");
    const target = String(
      args.name || args.title || args.to || act,
    );
    if (running)
      return { verb: L("蜂群调度", "Swarm"), target: `${act} ${target}`, isFile: false };
    if (failed)
      return { verb: L("蜂群异常", "Swarm failed"), target: `${act} ${target}`, isFile: false };
    return { verb: L("蜂群协作", "Swarm"), target: `${act} · ${target}`, isFile: false };
  }

  if (toolName === "shell") {
    const cmd = compactCommand(String(args.command || ""));
    if (denied) return { verb: L("已拒绝命令", "Denied command"), target: cmd, isFile: false };
    if (running)
      return {
        verb:
          status === "pending_approval"
            ? L("等待批准命令", "Awaiting approval")
            : L("正在运行", "Running"),
        target: cmd,
        isFile: false,
      };
    if (failed) return { verb: L("命令失败", "Command failed"), target: cmd, isFile: false };
    return { verb: L("运行了", "Ran"), target: cmd, isFile: false };
  }

  if (toolName === "edit" || toolName === "write") {
    const file =
      baseName(String(args.path || step.diff?.path || "")) || L("文件", "file");
    const isCreate = toolName === "write" && step.diff?.created !== false;
    if (denied) return { verb: L("已拒绝写入", "Denied write"), target: file, isFile: true };
    if (running)
      return {
        verb:
          status === "pending_approval"
            ? isCreate
              ? L("等待批准新建", "Awaiting create approval")
              : L("等待批准编辑", "Awaiting edit approval")
            : isCreate
              ? L("正在新建", "Creating")
              : L("正在编辑", "Editing"),
        target: file,
        isFile: true,
      };
    if (failed) return { verb: L("编辑失败", "Edit failed"), target: file, isFile: true };
    return {
      verb: isCreate ? L("创建了", "Created") : L("编辑了", "Edited"),
      target: file,
      isFile: true,
    };
  }

  if (toolName === "read") {
    const file = baseName(String(args.path || "")) || L("文件", "file");
    const range =
      args.start_line || args.end_line
        ? ` (${args.start_line || 1}-${args.end_line || "EOF"})`
        : "";
    if (denied) return { verb: L("已拒绝读取", "Denied read"), target: file, isFile: true };
    if (running)
      return { verb: L("正在读取", "Reading"), target: file + range, isFile: true };
    if (failed) return { verb: L("读取失败", "Read failed"), target: file, isFile: true };
    return { verb: L("读取了", "Read"), target: file + range, isFile: true };
  }

  if (toolName === "list") {
    const dir = baseName(String(args.path || "")) || L("工作区", "workspace");
    if (denied) return { verb: L("已拒绝浏览", "Denied list"), target: dir, isFile: false };
    if (running) return { verb: L("正在浏览目录", "Listing"), target: dir, isFile: false };
    if (failed) return { verb: L("浏览失败", "List failed"), target: dir, isFile: false };
    return { verb: L("浏览了目录", "Listed"), target: dir, isFile: false };
  }

  if (toolName === "search") {
    const pat = compactCommand(String(args.pattern || ""), 42);
    if (denied) return { verb: L("已拒绝搜索", "Denied search"), target: pat, isFile: false };
    if (running) return { verb: L("正在搜索", "Searching"), target: pat, isFile: false };
    if (failed) return { verb: L("搜索失败", "Search failed"), target: pat, isFile: false };
    return { verb: L("搜索了", "Searched"), target: pat, isFile: false };
  }

  if (toolName === "computer") {
    const { actions } = normalizeComputerActions("computer", args);
    const target = summarizeComputerActions(actions) || L("桌面", "desktop");
    if (denied) return { verb: L("已拒绝桌面操作", "Denied computer"), target, isFile: false };
    if (running) return { verb: L("正在操作桌面", "Computer"), target, isFile: false };
    if (failed) return { verb: L("桌面操作失败", "Computer failed"), target, isFile: false };
    return { verb: L("操作了桌面", "Computer"), target, isFile: false };
  }

  if (toolName === "computer_screenshot") {
    const target = L("桌面画面", "desktop screen");
    if (denied) return { verb: L("已拒绝截屏", "Denied screenshot"), target, isFile: false };
    if (running) return { verb: L("正在截取", "Capturing"), target, isFile: false };
    if (failed) return { verb: L("截屏失败", "Screenshot failed"), target, isFile: false };
    return { verb: L("截取了", "Captured"), target, isFile: false };
  }

  if (toolName === "computer_mouse") {
    const act = String(args.action || "click");
    const pos =
      args.x !== undefined && args.y !== undefined
        ? ` (${args.x}, ${args.y})`
        : "";
    const target = `${act}${pos}`;
    if (denied) return { verb: L("已拒绝鼠标", "Denied mouse"), target, isFile: false };
    if (running) return { verb: L("正在操作鼠标", "Mouse"), target, isFile: false };
    if (failed) return { verb: L("鼠标操作失败", "Mouse failed"), target, isFile: false };
    return { verb: L("鼠标操作", "Mouse"), target, isFile: false };
  }

  if (toolName === "computer_keyboard") {
    const act = String(args.action || "type");
    const detail =
      act === "type"
        ? compactCommand(String(args.text || ""), 36)
        : act === "hotkey" && Array.isArray(args.keys)
          ? args.keys.join("+")
          : String(args.key || "");
    if (denied) return { verb: L("已拒绝键盘", "Denied keyboard"), target: detail, isFile: false };
    if (running) return { verb: L("正在输入", "Typing"), target: detail, isFile: false };
    if (failed) return { verb: L("键盘输入失败", "Keyboard failed"), target: detail, isFile: false };
    return { verb: L("键盘操作", "Keyboard"), target: detail, isFile: false };
  }

  if (toolName === "computer_windows") {
    const act = String(args.action || "list");
    const target =
      act === "focus"
        ? String(args.title || L("窗口", "window"))
        : L("桌面窗口列表", "desktop windows");
    if (denied) return { verb: L("已拒绝窗口", "Denied windows"), target, isFile: false };
    if (running)
      return {
        verb: act === "focus" ? L("正在聚焦", "Focusing") : L("正在枚举", "Listing"),
        target,
        isFile: false,
      };
    if (failed) return { verb: L("窗口操作失败", "Windows failed"), target, isFile: false };
    return {
      verb: act === "focus" ? L("聚焦了窗口", "Focused") : L("获取了", "Listed"),
      target,
      isFile: false,
    };
  }

  if (toolName === "computer_ui_tree") {
    const target = L("窗口控件树", "UI accessibility tree");
    if (denied) return { verb: L("已拒绝读取", "Denied UI tree"), target, isFile: false };
    if (running) return { verb: L("正在读取", "Inspecting"), target, isFile: false };
    if (failed) return { verb: L("读取控件树失败", "UI tree failed"), target, isFile: false };
    return { verb: L("读取了", "Inspected"), target, isFile: false };
  }

  return {
    verb: running
      ? L("正在调用", "Calling")
      : failed
        ? L("调用失败", "Call failed")
        : L("调用了", "Called"),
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
  let agentCount = 0;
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
    } else if (s.toolName === "subagent" || s.toolName === "swarm") {
      agentCount++;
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
        runningLabel = L("正在思考…", "Thinking…");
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
  if (editedFiles.size > 0)
    parts.push(
      L(
        `修改 ${editedFiles.size} 个文件`,
        `Edited ${editedFiles.size} file${editedFiles.size > 1 ? "s" : ""}`,
      ),
    );
  if (agentCount > 0)
    parts.push(
      L(
        `协同 ${agentCount} 次子代理`,
        `${agentCount} subagent call${agentCount > 1 ? "s" : ""}`,
      ),
    );
  if (exploreCount > 0)
    parts.push(L(`查阅 ${exploreCount} 项`, `Explored ${exploreCount}`));
  if (commandCount > 0)
    parts.push(
      L(
        `运行 ${commandCount} 条命令`,
        `Ran ${commandCount} command${commandCount > 1 ? "s" : ""}`,
      ),
    );
  if (!parts.length && thinkingCount > 0)
    parts.push(
      L(
        `思考 ${thinkingCount} 次`,
        `Thought ${thinkingCount} time${thinkingCount > 1 ? "s" : ""}`,
      ),
    );

  const detail = parts.join(" · ");

  if (running) {
    return {
      headline: runningLabel || L("正在执行任务…", "Working…"),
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
    headline:
      detail ||
      L(`执行了 ${entries.length} 项操作`, `Completed ${entries.length} steps`),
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

      // Final report exists only when this turn is NOT currently live-busy,
      // and has a final assistant prose message without tool calls.
      let finalRelIdx = -1;
      if (!(isLastTurn && opts.busy)) {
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
      }

      const turnLive =
        isLastTurn &&
        (Boolean(opts.busy) ||
          liveSteps.some(
            (ls) =>
              ls.status === "running" || ls.status === "pending_approval",
          ));

      // Helper to resolve tool calls of a message into TimelineSteps
      const resolveStepsForCall = (
        call: Tool,
        isDirectRef: { direct: boolean; hasAnyTool: boolean },
      ): TimelineStep => {
        consumedToolIds.add(call.id);
        isDirectRef.hasAnyTool = true;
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
          if (!meta?.direct) isDirectRef.direct = false;
          return {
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
            clickMarker: meta?.clickMarker,
            subagentId: meta?.subagentId,
            workerName: meta?.workerName,
          };
        }
        const live = liveSteps.find((s) => s.id === call.id);
        if (!live?.direct) isDirectRef.direct = false;
        return {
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
          clickMarker: live?.clickMarker,
          subagentId: live?.subagentId,
          workerName: live?.workerName,
        };
      };

      // LIVE MODE (Codex / AGY style):
      // Show intermediate assistant reports between collapsed work groups!
      if (turnLive) {
        let segEntries: WorkEntry[] = [];
        let segIdx = 0;
        const flushSegment = (liveSeg: boolean) => {
          if (!segEntries.length) return;
          const compressed = compressEntries(segEntries, mergeReads);
          items.push({
            kind: "turn_work",
            id: `turn-${turnStartIdx}-seg-${segIdx++}`,
            entries: compressed,
            live: liveSeg,
            direct: false,
            completedReport: false,
            startedAt: liveSeg ? opts.turnStartedAt : undefined,
          });
          segEntries = [];
        };

        const flags = { direct: true, hasAnyTool: false };
        for (let k = 0; k < turnMsgs.length; k++) {
          const tm = turnMsgs[k];
          const absIdx = turnStartIdx + k;
          if (tm.role === "system") continue;
          if (tm.role === "tool") {
            if (tm.tool_call_id && consumedToolIds.has(tm.tool_call_id))
              continue;
            const meta = tm.meta?.kind === "tool" ? tm.meta : undefined;
            const inferred = inferToolOk(
              meta?.toolName || "tool",
              tm.content,
              meta,
            );
            segEntries.push({
              kind: "tool",
              step: {
                id: tm.tool_call_id || `orphan-${absIdx}`,
                toolName: meta?.toolName || "tool",
                rawArgs: meta?.args ? JSON.stringify(meta.args) : "",
                args: meta?.args || {},
                status: inferred.denied
                  ? "denied"
                  : inferred.ok
                    ? "done"
                    : "error",
                output: tm.content,
                exitCode: inferred.exitCode,
                durationMs: meta?.durationMs,
                diff: meta?.diff,
                direct: meta?.direct,
                imageDataUrl: meta?.imageDataUrl,
                clickMarker: meta?.clickMarker,
                subagentId: meta?.subagentId,
                workerName: meta?.workerName,
              },
            });
            continue;
          }
          if (tm.role === "assistant") {
            if (tm.reasoning?.trim()) {
              segEntries.push({
                kind: "thinking",
                id: `think-${absIdx}`,
                text: tm.reasoning.trim(),
                durationMs: tm.reasoningMs,
              });
            }
            // Intermediate report between tool phases renders visibly outside the collapsed tray!
            if (tm.content.trim()) {
              flushSegment(false);
              items.push({
                kind: "assistant",
                index: absIdx,
                msg: tm,
                intermediate: true,
              });
            }
            if (tm.tool_calls?.length) {
              for (const call of tm.tool_calls) {
                segEntries.push({
                  kind: "tool",
                  step: resolveStepsForCall(call, flags),
                });
              }
            }
          }
        }

        if (opts.liveReasoning?.trim()) {
          segEntries.push({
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
          segEntries.push({
            kind: "tool",
            step: {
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
              clickMarker: ls.clickMarker,
              subagentId: ls.subagentId,
              workerName: ls.workerName,
            },
          });
        }
        flushSegment(true);
        continue;
      }

      // COMPLETED TURN MODE:
      // Auto-fold ALL work steps, thoughts, and intermediate reports into ONE collapsed
      // "Worked for Xs" tray right above the final report!
      const rawEntries: WorkEntry[] = [];
      const flags = { direct: turnMsgs.length > 0, hasAnyTool: false };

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
          flags.hasAnyTool = true;
          if (!meta?.direct) flags.direct = false;
          rawEntries.push({
            kind: "tool",
            step: {
              id: tm.tool_call_id || `orphan-${absIdx}`,
              toolName: meta?.toolName || "tool",
              rawArgs: meta?.args ? JSON.stringify(meta.args) : "",
              args: meta?.args || {},
              status: inferred.denied
                ? "denied"
                : inferred.ok
                  ? "done"
                  : "error",
              output: tm.content,
              exitCode: inferred.exitCode,
              durationMs: meta?.durationMs,
              diff: meta?.diff,
              direct: meta?.direct,
              imageDataUrl: meta?.imageDataUrl,
              clickMarker: meta?.clickMarker,
              subagentId: meta?.subagentId,
              workerName: meta?.workerName,
            },
          });
          continue;
        }

        if (tm.role === "assistant") {
          if (tm.reasoning?.trim()) {
            flags.direct = false;
            rawEntries.push({
              kind: "thinking",
              id: `think-${absIdx}`,
              text: tm.reasoning.trim(),
              durationMs: tm.reasoningMs,
            });
          }

          // Fold intermediate reports into the completed turn's unified work tray
          if (k !== finalRelIdx && tm.content.trim()) {
            flags.direct = false;
            rawEntries.push({
              kind: "note",
              id: `note-${absIdx}`,
              content: tm.content.trim(),
            });
          }

          if (tm.tool_calls?.length) {
            for (const call of tm.tool_calls) {
              rawEntries.push({
                kind: "tool",
                step: resolveStepsForCall(call, flags),
              });
            }
          }
        }
      }

      const finalMsg = finalRelIdx >= 0 ? turnMsgs[finalRelIdx] : null;
      const reportMeta =
        finalMsg?.meta?.kind === "report" ? finalMsg.meta : undefined;

      if (rawEntries.length > 0) {
        const compressed = compressEntries(rawEntries, mergeReads);
        items.push({
          kind: "turn_work",
          id: `turn-${turnStartIdx}`,
          entries: compressed,
          live: false,
          direct: flags.hasAnyTool && flags.direct && !finalMsg,
          completedReport: Boolean(finalMsg),
          turnDurationMs: reportMeta?.turnDurationMs,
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
