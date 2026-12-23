import type { Session } from "@websharp/sdk";
import {
  type DiffInfo,
  type PermissionMode,
  type Tool,
  type ToolMeta,
  safeParseArgs,
} from "./agentTypes";
import {
  computerUse,
  computerUseTools,
  isComputerUseTool,
  isDangerousComputerAction,
  isReadOnlyComputerAction,
  normalizeComputerActions,
  summarizeComputerActions,
  type CuClickMarker,
} from "./agentComputerUse";
import { L } from "./i18n";

export const subagentTool = {
  type: "function" as const,
  function: {
    name: "subagent",
    description:
      "Spawn an independent subagent with its own context to research, inspect files, analyze code, review, or perform a focused subtask in parallel. Use multiple subagent calls in one turn to parallelize independent work.",
    parameters: {
      type: "object",
      properties: {
        role: {
          type: "string",
          description:
            "Short job title for the subagent, e.g. 'Codebase Researcher', 'Security Reviewer', 'Test Writer'",
        },
        prompt: {
          type: "string",
          description:
            "Clear, self-contained task instructions and what output to return",
        },
        read_only: {
          type: "boolean",
          description:
            "If true (default), restrict the subagent to read/list/search only; set false to allow edit/write/shell",
        },
        model: {
          type: "string",
          description: "Optional model ID override for this subagent",
        },
      },
      required: ["role", "prompt"],
      additionalProperties: false,
    },
  },
};

export const swarmTool = {
  type: "function" as const,
  function: {
    name: "swarm",
    description:
      "Manage a multi-agent Swarm on a shared message board. Actions: 'title' sets the swarm title; 'add' spawns a named worker (or sharded workers when 'tasks' is provided) and runs them in parallel; 'status' lists workers and board activity; 'post' sends follow-up instructions to a waiting worker or posts to the board; 'kill' ends a worker.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["title", "add", "status", "post", "kill"],
          description: "Swarm management action",
        },
        title: {
          type: "string",
          description: "Short title for the swarm (used with action='title')",
        },
        name: {
          type: "string",
          description:
            "Worker roster name (lowercase slug, e.g. 'frontend', 'auditor', 'worker') for add/post/kill",
        },
        role: {
          type: "string",
          description: "Human-readable role title for the worker",
        },
        brief: {
          type: "string",
          description:
            "Assignment brief posted to the shared board explaining what this worker owns and what done looks like",
        },
        tasks: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional array of per-worker subtask slices for action='add', spawning <name>-1..k in parallel",
        },
        message: {
          type: "string",
          description: "Message body for action='post'",
        },
        to: {
          type: "string",
          description:
            "Target worker name to wake/instruct for action='post' (omit to broadcast)",
        },
        read_only: {
          type: "boolean",
          description:
            "If true, restrict spawned worker(s) to read-only inspection",
        },
        model: {
          type: "string",
          description: "Optional model ID for spawned worker(s)",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
};

export const agentTools = [
  {
    type: "function" as const,
    function: {
      name: "list",
      description: "List files and folders in a directory",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Directory path (relative to workspace or absolute)",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "read",
      description:
        "Read a UTF-8 file with optional 1-based line range (start_line, end_line)",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path" },
          start_line: {
            type: "integer",
            description: "Optional 1-based starting line number",
          },
          end_line: {
            type: "integer",
            description: "Optional 1-based ending line number",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "edit",
      description:
        "Edit an existing UTF-8 file by replacing exact old_text with new_text",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Target file path" },
          old_text: {
            type: "string",
            description: "Exact text segment to replace",
          },
          new_text: { type: "string", description: "Replacement text" },
          replace_all: {
            type: "boolean",
            description: "Replace all occurrences if true",
          },
        },
        required: ["path", "old_text", "new_text"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "write",
      description:
        "Create a new UTF-8 file (or overwrite if overwrite is true)",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path" },
          text: { type: "string", description: "Full file contents" },
          overwrite: {
            type: "boolean",
            description: "Allow replacing an existing file",
          },
        },
        required: ["path", "text"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search",
      description:
        "Search text pattern in files under workspace or target path",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description: "Plain text or regex search query",
          },
          path: {
            type: "string",
            description: "Optional subdirectory or file path",
          },
        },
        required: ["pattern"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "shell",
      description: "Run a shell command in the workspace directory",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run" },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
];

export const readOnlyTools = agentTools.filter((t) =>
  ["list", "read", "search"].includes(t.function.name),
);

export function getActiveTools(
  opts:
    | boolean
    | {
        includeWorkspace?: boolean;
        includeComputerUse?: boolean;
        includeSubagent?: boolean;
        includeSwarm?: boolean;
        readOnly?: boolean;
      },
): readonly Record<string, unknown>[] {
  if (typeof opts === "boolean") {
    return opts
      ? [...agentTools, subagentTool, ...computerUseTools]
      : [...agentTools, subagentTool];
  }
  const out: Record<string, unknown>[] = [];
  if (opts.includeWorkspace !== false) {
    out.push(...(opts.readOnly ? readOnlyTools : agentTools));
  }
  if (opts.includeSubagent !== false) out.push(subagentTool);
  if (opts.includeSwarm) out.push(swarmTool);
  if (opts.includeComputerUse && !opts.readOnly) out.push(...computerUseTools);
  return out;
}

export function normalizePath(p: string): string {
  const parts: string[] = [];
  const winDrive = /^[a-z]:/i.test(p) ? p.slice(0, 2).toLowerCase() : "";
  const unc = p.startsWith("\\\\");
  const body = winDrive ? p.slice(2) : unc ? p.slice(2) : p;
  for (const seg of body.split(/[\\/]+/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
    } else {
      parts.push(seg);
    }
  }
  if (winDrive) return winDrive + "\\" + parts.join("\\");
  if (unc) return "\\\\" + parts.join("\\");
  return (p.startsWith("/") ? "/" : "") + parts.join("/");
}

export function resolvePath(
  inputPath: string | undefined,
  cwd: string,
): string {
  const raw = String(inputPath || "").trim();
  if (!raw || raw === ".") return cwd;
  if (/^(?:[a-z]:|\\\\|\/)/i.test(raw)) return normalizePath(raw);
  const sep = cwd.includes("\\") ? "\\" : "/";
  const base = cwd.replace(/[\\/]+$/, "");
  return normalizePath(base + sep + raw);
}

export function isInsideWorkspace(
  inputPath: string | undefined,
  cwd: string,
): boolean {
  if (!cwd) return false;
  const root = normalizePath(cwd).toLowerCase();
  const target = resolvePath(inputPath, cwd).toLowerCase();
  if (target === root) return true;
  const sep = root.includes("\\") ? "\\" : "/";
  return target.startsWith(root.endsWith(sep) ? root : root + sep);
}

export function isDangerousCommand(command: string): boolean {
  return /\b(rm\s+-[^\n]*r[^\n]*f|Remove-Item\b[^\n]*-Recurse[^\n]*-Force|Format-Volume|Clear-Disk|del\s+\/[sq]|rd\s+\/s|git\s+reset\s+--hard|git\s+push\s+--force)\b/i.test(
    command,
  );
}

export function needsApproval(
  permission: PermissionMode,
  call: Tool,
  cwd: string,
  sessionAllowed: Set<string>,
  guardDangerous = true,
): boolean {
  const name = call.function.name;
  // Orchestration tools (subagent/swarm) delegate actual file/shell approvals to their steps
  if (name === "subagent" || name === "swarm") return false;
  const args = safeParseArgs(call.function.arguments);
  if (
    guardDangerous &&
    permission !== "full" &&
    name === "shell" &&
    isDangerousCommand(String(args.command || ""))
  ) {
    return true;
  }
  if (
    guardDangerous &&
    permission !== "full" &&
    isComputerUseTool(name) &&
    isDangerousComputerAction(name, args)
  ) {
    return true;
  }
  if (permission === "full") return false;
  if (sessionAllowed.has(name)) return false;
  if (isComputerUseTool(name)) {
    // Observation (screenshot / ui_tree / list_windows / wait) flows smoothly in auto mode;
    // in ask mode, mutating desktop actions ask once unless session-approved.
    if (permission === "auto") return false;
    return !isReadOnlyComputerAction(name, args);
  }
  if (permission === "ask") return true;
  if (name === "shell") return true;
  if (["list", "read", "search", "edit", "write"].includes(name)) {
    return !isInsideWorkspace(
      typeof args.path === "string" ? args.path : ".",
      cwd,
    );
  }
  return true;
}

export function computeLineDiff(
  path: string,
  before: string | null,
  after: string,
): DiffInfo {
  const oldLines =
    before === null ? [] : before.replace(/\r\n/g, "\n").split("\n");
  const newLines = after.replace(/\r\n/g, "\n").split("\n");

  if (before === null) {
    const patch = newLines.map((l) => "+" + l).join("\n");
    return {
      path,
      added: newLines.length,
      removed: 0,
      patch,
      before: null,
      after,
      created: true,
    };
  }

  if (oldLines.length * newLines.length > 300000) {
    let prefix = 0;
    while (
      prefix < oldLines.length &&
      prefix < newLines.length &&
      oldLines[prefix] === newLines[prefix]
    ) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] ===
        newLines[newLines.length - 1 - suffix]
    ) {
      suffix++;
    }
    const removedLines = oldLines.slice(prefix, oldLines.length - suffix);
    const addedLines = newLines.slice(prefix, newLines.length - suffix);
    const ctxBefore = oldLines.slice(Math.max(0, prefix - 2), prefix);
    const ctxAfter = oldLines.slice(
      oldLines.length - suffix,
      Math.min(oldLines.length, oldLines.length - suffix + 2),
    );
    const patch = [
      `@@ -${prefix + 1},${removedLines.length} +${prefix + 1},${addedLines.length} @@`,
      ...ctxBefore.map((l) => " " + l),
      ...removedLines.map((l) => "-" + l),
      ...addedLines.map((l) => "+" + l),
      ...ctxAfter.map((l) => " " + l),
    ].join("\n");
    return {
      path,
      added: addedLines.length,
      removed: removedLines.length,
      patch,
      before,
      after,
      created: false,
    };
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint16Array[] = Array.from(
    { length: m + 1 },
    () => new Uint16Array(n + 1),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  type Op = {
    type: " " | "+" | "-";
    line: string;
    oldNo?: number;
    newNo?: number;
  };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: " ", line: oldLines[i], oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "-", line: oldLines[i], oldNo: i + 1 });
      removed++;
      i++;
    } else {
      ops.push({ type: "+", line: newLines[j], newNo: j + 1 });
      added++;
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "-", line: oldLines[i], oldNo: i + 1 });
    removed++;
    i++;
  }
  while (j < n) {
    ops.push({ type: "+", line: newLines[j], newNo: j + 1 });
    added++;
    j++;
  }

  const CONTEXT = 3;
  const changedIdx: number[] = [];
  ops.forEach((op, idx) => {
    if (op.type !== " ") changedIdx.push(idx);
  });

  if (!changedIdx.length) {
    return {
      path,
      added: 0,
      removed: 0,
      patch: L("(无内容变更)", "(No content changes)"),
      before,
      after,
      created: false,
    };
  }

  const hunks: string[] = [];
  let hStart = Math.max(0, changedIdx[0] - CONTEXT);
  let hEnd = Math.min(ops.length - 1, changedIdx[0] + CONTEXT);
  const flushHunk = (start: number, end: number) => {
    const slice = ops.slice(start, end + 1);
    const firstOld = slice.find((o) => o.oldNo)?.oldNo ?? 1;
    const firstNew = slice.find((o) => o.newNo)?.newNo ?? 1;
    const oldLen = slice.filter((o) => o.type !== "+").length;
    const newLen = slice.filter((o) => o.type !== "-").length;
    hunks.push(
      `@@ -${firstOld},${oldLen} +${firstNew},${newLen} @@\n` +
        slice.map((o) => o.type + o.line).join("\n"),
    );
  };

  for (let k = 1; k < changedIdx.length; k++) {
    const idx = changedIdx[k];
    if (idx - CONTEXT <= hEnd + 1) {
      hEnd = Math.min(ops.length - 1, idx + CONTEXT);
    } else {
      flushHunk(hStart, hEnd);
      hStart = Math.max(0, idx - CONTEXT);
      hEnd = Math.min(ops.length - 1, idx + CONTEXT);
    }
  }
  flushHunk(hStart, hEnd);

  return {
    path,
    added,
    removed,
    patch: hunks.join("\n"),
    before,
    after,
    created: false,
  };
}

export async function executeTool(
  rt: Session,
  call: Tool,
  cwd: string,
  signal: AbortSignal,
  onStream?: (text: string) => void,
  direct = false,
  timeoutMs = 120000,
  envOpts?: { sandboxMode?: string; platform?: string },
): Promise<{ content: string; meta: ToolMeta }> {
  const started = performance.now();
  const args = safeParseArgs(call.function.arguments);
  const name = call.function.name;
  const platform = envOpts?.platform || "";
  const sandboxMode = envOpts?.sandboxMode || "sandbox";
  const isWin =
    platform === "windows" ||
    (!platform &&
      (cwd.includes("\\") ||
        /win/i.test(navigator.platform || navigator.userAgent)));

  if (!cwd && name !== "shell" && !isComputerUseTool(name)) {
    throw Error(L("请先选择工作区", "Please select a workspace folder first"));
  }
  signal.throwIfAborted();

  if (isComputerUseTool(name)) {
    const norm = normalizeComputerActions(name, args);
    const actionSummary = summarizeComputerActions(norm.actions);
    onStream?.(
      L(
        `正在执行桌面操作：${actionSummary}`,
        `Running desktop action: ${actionSummary}`,
      ),
    );
    const res = await computerUse.invoke(
      rt,
      sandboxMode,
      platform,
      "batch",
      {
        actions: norm.actions,
        auto_screenshot: norm.autoScreenshot,
        max_width: norm.maxWidth,
        quality: norm.quality,
        monitor: norm.monitor,
        action_tag: actionSummary.slice(0, 36),
      },
      signal,
      Math.min(timeoutMs, 35000),
    );

    const stepResults: any[] = Array.isArray(res.results) ? res.results : [];
    const failedStep = stepResults.find((r) => r && r.ok === false);
    const allOk = res.ok !== false && !failedStep;

    // Pick final screenshot: auto post-action screenshot OR last explicit screenshot in batch
    let finalShot: any = res.screenshot && res.screenshot.dataBase64 ? res.screenshot : null;
    if (!finalShot) {
      for (let i = stepResults.length - 1; i >= 0; i--) {
        if (stepResults[i]?.dataBase64) {
          finalShot = stepResults[i];
          break;
        }
      }
    }

    // Extract last pointer coordinates for click reticle overlay in the UI
    let clickMarker: CuClickMarker | undefined;
    for (let i = norm.actions.length - 1; i >= 0; i--) {
      const a = norm.actions[i];
      if (
        (a.type === "click" ||
          a.type === "double_click" ||
          a.type === "triple_click" ||
          a.type === "right_click" ||
          a.type === "middle_click" ||
          a.type === "move" ||
          a.type === "drag") &&
        a.x !== undefined &&
        a.y !== undefined
      ) {
        const refW =
          Number(finalShot?.width) ||
          computerUse.latestSnapshot?.width ||
          1024;
        const refH =
          Number(finalShot?.height) ||
          computerUse.latestSnapshot?.height ||
          576;
        const tx = a.type === "drag" ? (a.end_x ?? a.endX ?? a.x) : a.x;
        const ty = a.type === "drag" ? (a.end_y ?? a.endY ?? a.y) : a.y;
        clickMarker = {
          x: Number(tx),
          y: Number(ty),
          width: refW,
          height: refH,
          label: a.type,
        };
        break;
      }
    }

    const timing =
      res.timing && typeof res.timing === "object"
        ? {
            execMs: Number(res.timing.execMs || 0),
            settleMs: Number(res.timing.settleMs || 0),
            captureMs: Number(res.timing.captureMs || 0),
            totalMs: Number(res.timing.totalMs || 0),
          }
        : undefined;

    const dataUrl = finalShot
      ? computerUse.recordSnapshot(finalShot, {
          marker: clickMarker,
          lastAction: actionSummary,
          timing,
        })
      : undefined;

    // Strip raw base64 from text payload fed to LLM (image goes through Vision channel)
    const cleanResults = stepResults.map((r) => {
      if (!r || typeof r !== "object") return r;
      if (!("dataBase64" in r)) return r;
      const { dataBase64: _drop, ...rest } = r;
      return rest;
    });

    const timingTag =
      timing && timing.totalMs > 0
        ? ` · ${timing.totalMs}ms`
        : finalShot?.captureMs
          ? ` · ${Number(finalShot.captureMs)}ms`
          : "";

    const lines: string[] = [];
    if (failedStep) {
      lines.push(
        L(
          `桌面操作出错：${String(failedStep.error || "未知错误")}`,
          `Desktop action failed: ${String(failedStep.error || "Unknown error")}`,
        ),
      );
    } else {
      lines.push(
        L(`已执行：${actionSummary}${timingTag}`, `Executed: ${actionSummary}${timingTag}`),
      );
    }

    if (finalShot) {
      const activeWin = finalShot.activeWindow
        ? ` | ${L("当前窗口", "Active")}: ${finalShot.activeWindow}`
        : "";
      const curStr =
        finalShot.cursor && finalShot.cursor.x >= 0
          ? ` | ${L("光标", "Cursor")}: (${finalShot.cursor.x}, ${finalShot.cursor.y})`
          : "";
      lines.push(
        L(
          `桌面画面 ${finalShot.width}×${finalShot.height}（捕获区域 ${finalShot.captureWidth || finalShot.screenWidth}×${finalShot.captureHeight || finalShot.screenHeight}，比例 ${Number(finalShot.scaleX || 1).toFixed(2)}×${Number(finalShot.scaleY || 1).toFixed(2)}）${activeWin}${curStr}`,
          `Screen ${finalShot.width}×${finalShot.height} (capture ${finalShot.captureWidth || finalShot.screenWidth}×${finalShot.captureHeight || finalShot.screenHeight}, scale ${Number(finalShot.scaleX || 1).toFixed(2)}×${Number(finalShot.scaleY || 1).toFixed(2)})${activeWin}${curStr}`,
        ),
      );
    }

    // Include structured data for non-screenshot queries (windows, ui_tree, clipboard)
    const richPayloads = cleanResults.filter(
      (r) =>
        r &&
        (Array.isArray(r.windows) ||
          Array.isArray(r.nodes) ||
          typeof r.text === "string" ||
          r.ok === false),
    );
    if (richPayloads.length > 0) {
      lines.push(
        JSON.stringify(
          richPayloads.length === 1 ? richPayloads[0] : richPayloads,
          null,
          2,
        ),
      );
    }

    return {
      content: lines.join("\n"),
      meta: {
        kind: "tool",
        toolName: name,
        args,
        ok: allOk,
        durationMs: performance.now() - started,
        imageDataUrl: dataUrl,
        clickMarker,
      },
    };
  }

  switch (name) {
    case "list": {
      const target = resolvePath(
        typeof args.path === "string" ? args.path : ".",
        cwd,
      );
      const res = await rt.fs.list({ path: target });
      const content = JSON.stringify(res, null, 2);
      return {
        content,
        meta: {
          kind: "tool",
          toolName: "list",
          args: { ...args, path: target },
          ok: true,
          durationMs: performance.now() - started,
        },
      };
    }

    case "read": {
      const target = resolvePath(String(args.path || ""), cwd);
      const raw = await new Response(
        await rt.fs.read({ path: target }, { length: "131072", signal }),
      ).text();
      const lines = raw.replace(/\r\n/g, "\n").split("\n");
      const start = Math.max(1, Number(args.start_line) || 1);
      const end = Math.min(lines.length, Number(args.end_line) || lines.length);
      const sliced = lines.slice(start - 1, end);
      const numbered = sliced
        .map((line, idx) => `${start + idx} | ${line}`)
        .join("\n");
      const truncated = numbered.length > 32768;
      const content = truncated
        ? numbered.slice(0, 32768) +
          L(
            `\n… (已截断，文件共 ${lines.length} 行，可使用 start_line / end_line 分段读取)`,
            `\n… (truncated; file has ${lines.length} lines — use start_line / end_line)`,
          )
        : numbered;
      return {
        content,
        meta: {
          kind: "tool",
          toolName: "read",
          args: { ...args, path: target },
          ok: true,
          durationMs: performance.now() - started,
        },
      };
    }

    case "write": {
      const target = resolvePath(String(args.path || ""), cwd);
      const text = String(args.text ?? "");
      const overwrite = Boolean(args.overwrite);
      let before: string | null = null;
      if (overwrite) {
        try {
          before = await new Response(
            await rt.fs.read({ path: target }, { length: "262144", signal }),
          ).text();
        } catch {
          before = null;
        }
      }
      const w = (
        await rt.fs.write(
          { path: target },
          { mode: overwrite ? "replace" : "create", signal },
        )
      ).getWriter();
      await w.write(new TextEncoder().encode(text));
      await w.close();
      const diff = computeLineDiff(target, before, text);
      return {
        content:
          (before === null
            ? L("文件已创建 ", "Created ")
            : L("文件已写入 ", "Wrote ")) +
          target +
          ` (+${diff.added} -${diff.removed})`,
        meta: {
          kind: "tool",
          toolName: "write",
          args: { path: target, overwrite },
          ok: true,
          durationMs: performance.now() - started,
          diff,
        },
      };
    }

    case "edit": {
      const target = resolvePath(String(args.path || ""), cwd);
      const oldText = String(args.old_text ?? "");
      const newText = String(args.new_text ?? "");
      const replaceAll = Boolean(args.replace_all);
      if (!oldText)
        throw Error(L("old_text 不能为空", "old_text cannot be empty"));
      const before = await new Response(
        await rt.fs.read({ path: target }, { length: "524288", signal }),
      ).text();
      const usesCrlf = before.includes("\r\n");
      const normBefore = before.replace(/\r\n/g, "\n");
      const normOld = oldText.replace(/\r\n/g, "\n");
      const normNew = newText.replace(/\r\n/g, "\n");
      const parts = normBefore.split(normOld);
      if (parts.length === 1) {
        throw Error(
          L(
            "未找到匹配的 old_text，请先读取文件确认准确上下文",
            "old_text not found; read the file first to verify exact context",
          ),
        );
      }
      if (parts.length > 2 && !replaceAll) {
        throw Error(
          L(
            `找到 ${parts.length - 1} 处匹配，请提供更多上下文或设置 replace_all: true`,
            `Found ${parts.length - 1} matches; provide more context or set replace_all: true`,
          ),
        );
      }
      const normAfter = replaceAll
        ? parts.join(normNew)
        : parts[0] + normNew + parts.slice(1).join(normOld);
      const after = usesCrlf ? normAfter.replace(/\n/g, "\r\n") : normAfter;
      const w = (
        await rt.fs.write({ path: target }, { mode: "replace", signal })
      ).getWriter();
      await w.write(new TextEncoder().encode(after));
      await w.close();
      const diff = computeLineDiff(target, before, after);
      return {
        content: `${L("已更新", "Updated")} ${target} (+${diff.added} -${diff.removed})\n\n${diff.patch}`,
        meta: {
          kind: "tool",
          toolName: "edit",
          args: { path: target, replace_all: replaceAll },
          ok: true,
          durationMs: performance.now() - started,
          diff,
        },
      };
    }

    case "search": {
      const pattern = String(args.pattern || "").trim();
      if (!pattern)
        throw Error(L("搜索关键字不能为空", "Search pattern cannot be empty"));
      const target = resolvePath(
        typeof args.path === "string" ? args.path : ".",
        cwd,
      );
      let job;
      if (isWin) {
        const escapedPat = pattern.replaceAll("'", "''");
        const escapedTarget = target.replaceAll("'", "''");
        const ps = [
          "$ErrorActionPreference='SilentlyContinue'",
          `$t='${escapedTarget}'`,
          `$p='${escapedPat}'`,
          "if (Test-Path -LiteralPath $t -PathType Leaf) { $files = @(Get-Item -LiteralPath $t) }",
          "else { $files = Get-ChildItem -LiteralPath $t -Recurse -File | Where-Object { $_.FullName -notmatch '(\\\\|/)(node_modules|\\.git|target|dist|release)(\\\\|/)' -and $_.Length -lt 524288 } }",
          "$hits = $files | Select-String -Pattern $p -SimpleMatch | Select-Object -First 80",
          "if (!$hits) { Write-Output 'No matches found' } else { $hits | ForEach-Object { Write-Output ($_.Path + ':' + $_.LineNumber + ': ' + $_.Line.Trim()) } }",
        ].join("; ");
        job = await rt.process.shell({
          shell: "powershell",
          command: ps,
          cwd: cwd || undefined,
          lifetime: "session",
          timeoutMs: 30000,
        });
      } else {
        const shEsc = (v: string) => "'" + v.replace(/'/g, "'\\''") + "'";
        const cmd = `grep -rnF --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=target --exclude-dir=dist -- ${shEsc(pattern)} ${shEsc(target)} | head -n 80`;
        job = await rt.process.shell({
          shell: "bash",
          command: cmd,
          cwd: cwd || undefined,
          lifetime: "session",
          timeoutMs: 30000,
        });
      }
      const stop = () => void job.stop({ force: true }).catch(() => {});
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      try {
        let out = "";
        const decoder = new TextDecoder();
        for await (const e of job.output({ follow: true, signal })) {
          out = (out + decoder.decode(e.bytes, { stream: true })).slice(-32768);
          onStream?.(out);
        }
        await job.wait({ signal });
        return {
          content: out.trim() || L("未找到匹配内容", "No matches found"),
          meta: {
            kind: "tool",
            toolName: "search",
            args: { pattern, path: target },
            ok: true,
            durationMs: performance.now() - started,
          },
        };
      } finally {
        signal.removeEventListener("abort", stop);
      }
    }

    case "shell": {
      const command = String(args.command || "");
      const job = await rt.process.shell({
        shell: isWin ? "powershell" : "bash",
        command,
        cwd: cwd || undefined,
        lifetime: "session",
        timeoutMs,
      });
      const stop = () => void job.stop({ force: true }).catch(() => {});
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      try {
        let out = "";
        const decoder = new TextDecoder();
        for await (const e of job.output({ follow: true, signal })) {
          out = (out + decoder.decode(e.bytes, { stream: true })).slice(-32768);
          onStream?.(out);
        }
        const info = await job.wait({ signal });
        const exitCode = info.exitCode ?? info.state;
        const content = out + "\nexit " + exitCode;
        return {
          content,
          meta: {
            kind: "tool",
            toolName: "shell",
            args: { command },
            ok: exitCode === 0,
            exitCode,
            durationMs: performance.now() - started,
            direct,
          },
        };
      } finally {
        signal.removeEventListener("abort", stop);
      }
    }

    default:
      throw Error(L("不支持的操作：", "Unsupported tool: ") + name);
  }
}

export async function revertDiff(rt: Session, diff: DiffInfo): Promise<void> {
  if (diff.before === null) {
    await rt.fs.remove({ path: diff.path });
    return;
  }
  const w = (
    await rt.fs.write({ path: diff.path }, { mode: "replace" })
  ).getWriter();
  await w.write(new TextEncoder().encode(diff.before));
  await w.close();
}
