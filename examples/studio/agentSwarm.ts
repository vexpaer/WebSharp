/**
 * Autonomous Subagent & Antigravity-style Swarm Runtime.
 *
 * - `runSubagentLoop`: executes a child agent with its own message history,
 *   optional read-only or full workspace tools, streaming updates to the
 *   right inspector sidebar, and full abort support.
 * - `SwarmController`: manages a live roster of named worker agents on a
 *   shared message board (`title`, `add` single or sharded `tasks`, `status`,
 *   `post` / `@mention` follow-up instructions, `kill`), coordinating parallel
 *   workers just like Antigravity's Swarm mode.
 */
import type { Session } from "@websharp/sdk";
import {
  type DiffInfo,
  type Msg,
  type PermissionMode,
  type SwarmBoardPost,
  type SwarmSessionState,
  type SwarmWorker,
  type TimelineStep,
  type Tool,
  safeParseArgs,
} from "./agentTypes";
import { executeTool, getActiveTools, needsApproval } from "./agentTools";
import { errorText, uid } from "./common";
import { L } from "./i18n";

export type ChildCompletionFn = (
  msgs: Msg[],
  tools: readonly Record<string, unknown>[],
  signal: AbortSignal,
  paint: (body: string, reasoning: string) => void,
  modelOverride?: string,
) => Promise<Msg>;

export interface ChildEnv {
  rt?: Session;
  cwd: string;
  permission: PermissionMode;
  sessionAllowed: Set<string>;
  guardDangerous: boolean;
  commandTimeoutMs: number;
  sandboxMode: string;
  platform: string;
  instructions: string;
  defaultModel: string;
  complete: ChildCompletionFn;
}

export async function runChildAgentLoop(params: {
  role: string;
  systemPrompt: string;
  initialMessages: Msg[];
  readOnly: boolean;
  modelOverride?: string;
  env: ChildEnv;
  signal: AbortSignal;
  onUpdate: (patch: {
    streamText?: string;
    streamReasoning?: string;
    steps?: TimelineStep[];
    diffs?: DiffInfo[];
    messages?: Msg[];
  }) => void;
}): Promise<{
  result: string;
  messages: Msg[];
  steps: TimelineStep[];
  diffs: DiffInfo[];
}> {
  const { role, systemPrompt, readOnly, modelOverride, env, signal, onUpdate } =
    params;
  const messages: Msg[] = [...params.initialMessages];
  const steps: TimelineStep[] = [];
  const diffs: DiffInfo[] = [];

  const canUseWorkspaceTools = Boolean(env.rt && env.cwd);
  const childTools = canUseWorkspaceTools
    ? getActiveTools({
        includeWorkspace: true,
        includeSubagent: false,
        includeSwarm: false,
        includeComputerUse: false,
        readOnly,
      })
    : [];

  const sysMsg: Msg = {
    role: "system",
    content: systemPrompt,
  };

  for (;;) {
    signal.throwIfAborted();
    const reply = await env.complete(
      [sysMsg, ...messages],
      childTools,
      signal,
      (body, reasoning) => {
        onUpdate({ streamText: body, streamReasoning: reasoning });
      },
      modelOverride,
    );
    onUpdate({ streamText: "", streamReasoning: "" });

    if (!reply.tool_calls?.length) {
      messages.push(reply);
      onUpdate({ messages: [...messages], steps: [...steps], diffs: [...diffs] });
      return {
        result: reply.content.trim() || L("(子代理无文本输出)", "(No text output)"),
        messages,
        steps,
        diffs,
      };
    }

    messages.push(reply);

    for (const call of reply.tool_calls) {
      signal.throwIfAborted();
      const args = safeParseArgs(call.function.arguments);
      const step: TimelineStep = {
        id: call.id,
        toolName: call.function.name,
        rawArgs: call.function.arguments,
        args,
        status: "running",
        output: "",
      };
      steps.push(step);
      onUpdate({ steps: [...steps] });

      const updateStep = (patch: Partial<TimelineStep>) => {
        const idx = steps.findIndex((s) => s.id === call.id);
        if (idx >= 0) steps[idx] = { ...steps[idx], ...patch };
        onUpdate({ steps: [...steps] });
      };

      const isReadTool = ["list", "read", "search"].includes(call.function.name);
      const allowedByPolicy =
        env.rt &&
        (isReadTool ||
          !needsApproval(
            env.permission,
            call,
            env.cwd,
            env.sessionAllowed,
            env.guardDangerous,
          ));

      let resultText = "";
      let meta: Msg["meta"];
      if (!env.rt) {
        resultText = L(
          "未连接 Web# 本机运行时，无法执行本地工具",
          "Web# runtime not connected; cannot run local tool",
        );
        updateStep({ status: "error", output: resultText });
        meta = {
          kind: "tool",
          toolName: call.function.name,
          args,
          ok: false,
        };
      } else if (readOnly && !isReadTool) {
        resultText = L(
          `子代理 [${role}] 运行于只读模式，禁止调用 ${call.function.name}`,
          `Subagent [${role}] is read-only and cannot call ${call.function.name}`,
        );
        updateStep({ status: "denied", output: resultText });
        meta = {
          kind: "tool",
          toolName: call.function.name,
          args,
          ok: false,
          denied: true,
        };
      } else if (!allowedByPolicy) {
        resultText = L(
          `当前权限模式 (${env.permission}) 限制子代理自动执行 ${call.function.name}；请将权限切换为 Auto/Full Access 或由主 Agent 执行。`,
          `Permission mode (${env.permission}) blocks subagent from running ${call.function.name} automatically; switch to Auto/Full Access or run in main agent.`,
        );
        updateStep({ status: "denied", output: resultText });
        meta = {
          kind: "tool",
          toolName: call.function.name,
          args,
          ok: false,
          denied: true,
        };
      } else {
        try {
          const res = await executeTool(
            env.rt,
            call,
            env.cwd,
            signal,
            (chunk) => updateStep({ output: chunk }),
            false,
            env.commandTimeoutMs,
            { sandboxMode: env.sandboxMode, platform: env.platform },
          );
          resultText = res.content;
          meta = res.meta;
          if (res.meta.diff) diffs.push(res.meta.diff);
          updateStep({
            status: res.meta.ok ? "done" : "error",
            output: res.content,
            exitCode: res.meta.exitCode,
            durationMs: res.meta.durationMs,
            diff: res.meta.diff,
          });
        } catch (e) {
          resultText = errorText(e);
          meta = {
            kind: "tool",
            toolName: call.function.name,
            args,
            ok: false,
          };
          updateStep({ status: "error", output: resultText });
        }
      }

      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: resultText,
        meta,
      });
      onUpdate({ messages: [...messages], steps: [...steps], diffs: [...diffs] });
    }
  }
}

export function createEmptySwarm(): SwarmSessionState {
  return {
    active: false,
    title: "",
    workers: [],
    board: [],
  };
}

function sanitizeWorkerSlug(raw: string, fallback: string): string {
  const clean = (raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20);
  if (!clean || clean === "all" || clean === "coordinator") return fallback;
  return clean;
}

export class SwarmRuntime {
  private state: SwarmSessionState;
  private onChange: (next: SwarmSessionState) => void;

  constructor(
    initial: SwarmSessionState,
    onChange: (next: SwarmSessionState) => void,
  ) {
    this.state = {
      active: initial.active,
      title: initial.title,
      workers: [...initial.workers],
      board: [...initial.board],
    };
    this.onChange = onChange;
  }

  getState(): SwarmSessionState {
    return this.state;
  }

  private emit() {
    this.onChange({
      active: this.state.active,
      title: this.state.title,
      workers: [...this.state.workers],
      board: [...this.state.board],
    });
  }

  private postToBoard(post: Omit<SwarmBoardPost, "id" | "timestamp">) {
    this.state.board.push({
      ...post,
      id: uid(),
      timestamp: Date.now(),
    });
    this.emit();
  }

  private uniqueName(base: string): string {
    const existing = new Set(this.state.workers.map((w) => w.name));
    if (!existing.has(base)) return base;
    let n = 2;
    while (existing.has(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  }

  async executeToolCall(
    call: Tool,
    env: ChildEnv,
    signal: AbortSignal,
    onProgress?: (text: string) => void,
  ): Promise<{ content: string; diffs: DiffInfo[] }> {
    const args = safeParseArgs(call.function.arguments);
    const action = String(args.action || "status");

    if (!this.state.active) {
      this.state.active = true;
      this.emit();
    }

    if (action === "title") {
      const title = String(args.title || "").trim();
      if (title) {
        this.state.title = title;
        this.postToBoard({
          from: "coordinator",
          kind: "system",
          content: L(`蜂群主题：${title}`, `Swarm title: ${title}`),
        });
      }
      return {
        content: JSON.stringify({ ok: true, title: this.state.title }),
        diffs: [],
      };
    }

    if (action === "status") {
      const roster = this.state.workers.map((w) => ({
        name: w.name,
        role: w.role,
        model: w.model,
        state: w.state,
        steps: w.steps.length,
        diffs: w.diffs.length,
        summary: w.result ? w.result.slice(0, 240) : w.error || "",
      }));
      return {
        content: JSON.stringify(
          {
            title: this.state.title,
            workers: roster,
            boardCount: this.state.board.length,
          },
          null,
          2,
        ),
        diffs: [],
      };
    }

    if (action === "kill") {
      const name = String(args.name || "").trim();
      const target = this.state.workers.find((w) => w.name === name);
      if (!target) {
        return {
          content: JSON.stringify({
            ok: false,
            error: `Worker not found: ${name}`,
          }),
          diffs: [],
        };
      }
      target.state = "killed";
      target.endedAt = Date.now();
      this.postToBoard({
        from: "coordinator",
        to: target.name,
        kind: "system",
        content: L(`已结束 worker @${target.name}`, `Killed worker @${target.name}`),
      });
      return {
        content: JSON.stringify({ ok: true, killed: target.name }),
        diffs: [],
      };
    }

    if (action === "post") {
      const to = String(args.to || "").trim();
      const message = String(args.message || "").trim();
      if (!message) {
        return {
          content: JSON.stringify({ ok: false, error: "message is required" }),
          diffs: [],
        };
      }
      this.postToBoard({
        from: "coordinator",
        to: to || undefined,
        kind: "message",
        content: message,
      });
      if (!to) {
        return {
          content: JSON.stringify({ ok: true, broadcast: true }),
          diffs: [],
        };
      }
      const worker = this.state.workers.find((w) => w.name === to);
      if (!worker || worker.state === "killed") {
        return {
          content: JSON.stringify({
            ok: false,
            error: `Active worker not found: ${to}`,
          }),
          diffs: [],
        };
      }
      return this.runWorkerTurn(worker, message, env, signal, onProgress);
    }

    if (action === "add") {
      const baseSlug = sanitizeWorkerSlug(
        String(args.name || args.role || "worker"),
        "worker",
      );
      const role = String(args.role || baseSlug);
      const brief = String(args.brief || "").trim();
      const tasks = Array.isArray(args.tasks)
        ? args.tasks.map((t) => String(t)).filter(Boolean)
        : [];
      const readOnly = args.read_only !== false;
      const modelOverride =
        typeof args.model === "string" && args.model.trim()
          ? args.model.trim()
          : undefined;

      const specs = tasks.length
        ? tasks.map((slice, idx) => ({
            name: this.uniqueName(`${baseSlug}-${idx + 1}`),
            role: `${role} #${idx + 1}`,
            brief: `${brief}\n\nAssigned slice:\n${slice}`.trim(),
          }))
        : [
            {
              name: this.uniqueName(baseSlug),
              role,
              brief: brief || role,
            },
          ];

      const spawned: SwarmWorker[] = specs.map((spec) => ({
        id: uid(),
        name: spec.name,
        role: spec.role,
        brief: spec.brief,
        model: modelOverride || env.defaultModel,
        readOnly,
        state: "working",
        startedAt: Date.now(),
        streamText: "",
        streamReasoning: "",
        result: "",
        messages: [],
        steps: [],
        diffs: [],
      }));

      for (const w of spawned) {
        this.state.workers.push(w);
        this.postToBoard({
          from: "coordinator",
          to: w.name,
          kind: "brief",
          content: `@${w.name} (${w.role}): ${w.brief}`,
        });
      }

      onProgress?.(
        L(
          `已启动 ${spawned.length} 个蜂群 Worker：${spawned.map((w) => "@" + w.name).join(", ")}`,
          `Spawned ${spawned.length} swarm worker(s): ${spawned.map((w) => "@" + w.name).join(", ")}`,
        ),
      );

      const results = await Promise.all(
        spawned.map((w) =>
          this.runWorkerTurn(w, w.brief, env, signal, onProgress),
        ),
      );

      const allDiffs = results.flatMap((r) => r.diffs);
      const summary = spawned
        .map(
          (w) =>
            `### @${w.name} (${w.role}) [${w.state}]\n${w.result || w.error || ""}`,
        )
        .join("\n\n");

      return { content: summary, diffs: allDiffs };
    }

    return {
      content: JSON.stringify({ ok: false, error: `Unknown swarm action: ${action}` }),
      diffs: [],
    };
  }

  private async runWorkerTurn(
    worker: SwarmWorker,
    userPrompt: string,
    env: ChildEnv,
    signal: AbortSignal,
    onProgress?: (text: string) => void,
  ): Promise<{ content: string; diffs: DiffInfo[] }> {
    worker.state = "working";
    this.emit();

    const boardContext = this.state.board
      .slice(-8)
      .map((p) => `[${p.from}${p.to ? " -> @" + p.to : ""}]: ${p.content}`)
      .join("\n");

    const systemPrompt =
      `You are Swarm Worker @${worker.name} (${worker.role}) collaborating on a shared message board in Web# Agent Swarm Mode.` +
      (this.state.title ? ` Swarm title: ${this.state.title}.` : "") +
      ` Working directory: ${env.cwd || "not selected"}. ` +
      (worker.readOnly
        ? "You have read-only access (list/read/search). "
        : "You may read and edit files in the workspace. ") +
      "Complete your assigned brief thoroughly, verify concrete facts/paths, and report clearly back to @coordinator.\n" +
      (env.instructions ? env.instructions + "\n" : "") +
      (boardContext ? `\nRecent Swarm Board:\n${boardContext}` : "");

    const initialMessages: Msg[] = [
      ...worker.messages,
      { role: "user", content: userPrompt },
    ];

    try {
      const res = await runChildAgentLoop({
        role: `${worker.name} (${worker.role})`,
        systemPrompt,
        initialMessages,
        readOnly: worker.readOnly,
        modelOverride:
          worker.model !== env.defaultModel ? worker.model : undefined,
        env,
        signal,
        onUpdate: (patch) => {
          if (patch.streamText !== undefined) worker.streamText = patch.streamText;
          if (patch.streamReasoning !== undefined)
            worker.streamReasoning = patch.streamReasoning;
          if (patch.steps) worker.steps = patch.steps;
          if (patch.diffs) worker.diffs = patch.diffs;
          if (patch.messages) worker.messages = patch.messages;
          this.emit();
          if (patch.streamText) {
            onProgress?.(`@${worker.name}: ${patch.streamText.slice(-160)}`);
          }
        },
      });
      worker.messages = res.messages;
      worker.steps = res.steps;
      worker.diffs = res.diffs;
      worker.result = res.result;
      worker.state = "waiting";
      worker.endedAt = Date.now();
      this.postToBoard({
        from: worker.name,
        to: "coordinator",
        kind: "result",
        content: res.result,
      });
      return { content: res.result, diffs: res.diffs };
    } catch (e) {
      worker.state = "errored";
      worker.error = errorText(e);
      worker.endedAt = Date.now();
      this.postToBoard({
        from: worker.name,
        to: "coordinator",
        kind: "update",
        content: `Error: ${worker.error}`,
      });
      return { content: `Error (@${worker.name}): ${worker.error}`, diffs: [] };
    }
  }
}
